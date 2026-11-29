// Only one snapshot is in flight. Slow headsets skip intermediate snapshots.
export function watchLiveMap(onCloud, onStatus) {
  const worker = new Worker('/worker.mjs', {type: 'module'});
  let stopped = false, timer, request, etag, latest;
  function status(age) {
    if (latest.finished) {
      onStatus('回放结束 · 共 ' + latest.scans + ' 帧');
      return;
    }
    const label = latest.mode === 'bag' ? '记录回放' : '实时探索';
    const seconds = Math.floor(age / 1000);
    onStatus(seconds >= 5 ? label + ' · ' + seconds + ' 秒未更新' : label + ' · 第 ' + latest.scans + ' 帧', seconds >= 5);
  }
  function schedule() {
    if (!stopped) timer = setTimeout(poll, 1000);
  }
  let pendingTag, pendingAge;
  worker.onmessage = ({data}) => {
    if (stopped) return;
    if (data.error || !data.cloud?.live) onStatus('地图解析失败，正在重试');
    else {
      onCloud(data.cloud);
      latest = data.cloud.live;
      etag = pendingTag;
      status(pendingAge);
    }
    schedule();
  };
  worker.onerror = () => {
    if (!stopped) {
      onStatus('地图解码器异常，请暂停后重新连接');
      worker.terminate();
    }
  };
  async function poll() {
    request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 8000);
    try {
      const res = await fetch('/live/map.pcd', {cache: 'no-store', signal: request.signal,
        headers: etag ? {'If-None-Match': etag} : {}});
      if (stopped) return;
      const age = Number(res.headers.get('X-Map-Age'));
      if (res.status === 204) onStatus('等待无人机点云');
      else if (res.status === 304 && latest) status(age);
      else if (res.status === 200) {
        const bytes = await res.arrayBuffer();
        if (stopped) return;
        pendingTag = res.headers.get('ETag');
        pendingAge = age;
        worker.postMessage(bytes, [bytes]);
        return;
      } else throw Error('点云服务不可用');
    } catch {
      if (!stopped) onStatus('点云连接中断，正在重连', true);
    } finally {
      clearTimeout(timeout);
    }
    schedule();
  }
  poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
    request?.abort();
    worker.terminate();
  };
}

export async function recordingAvailable() {
  const res = await fetch('/replay', {method: 'HEAD', cache: 'no-store'});
  return res.headers.get('X-Replay') === 'ready';
}

// TCP chunks can split either the 4-byte length or the scan payload itself.
export async function* recordingSnapshots(reader) {
  const header = new Uint8Array(4);
  let frame = null, offset = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) {
      if (offset || frame) throw Error('回放数据中断');
      return;
    }
    let i = 0;
    while (i < value.length) {
      const dest = frame ?? header;
      const n = Math.min(dest.length - offset, value.length - i);
      dest.set(value.subarray(i, i + n), offset);
      i += n;
      offset += n;
      if (offset !== dest.length) continue;
      offset = 0;
      if (frame) {
        yield frame.buffer;
        frame = null;
      } else {
        const size = new DataView(header.buffer).getUint32(0, true);
        if (!size || size > 128 * 1024 * 1024) throw Error('回放快照长度异常');
        frame = new Uint8Array(size);
      }
    }
  }
}

function replayHeader(bytes) {
  const meta = JSON.parse(new TextDecoder().decode(bytes));
  const finite = (v, length) => Array.isArray(v) && v.length === length && v.every(Number.isFinite);
  if (!meta || ![2, 3].includes(meta.version) || !Number.isSafeInteger(meta.scans) || meta.scans < 1 ||
      !Number.isSafeInteger(meta.capacity) || meta.capacity < 1 || meta.capacity > 500000 ||
      typeof meta.frame !== 'string' || !finite(meta.min, 3) || !finite(meta.max, 3) ||
      !finite(meta.intensity, 2) || meta.min.some((v, i) => v > meta.max[i])) {
    throw Error('飞行记录格式有误');
  }
  return meta;
}

export function decodeReplayScan(bytes, version, expectedScan) {
  const view = new DataView(bytes);
  if (bytes.byteLength < 4 || view.getUint32(0, true) !== expectedScan) throw Error('飞行记录帧不完整');
  let offset = 4, pose = null;
  if (version === 3) {
    if (bytes.byteLength < 8) throw Error('里程计数据不完整');
    const present = view.getUint32(4, true);
    if (present > 1) throw Error('无效的里程计标记');
    offset = present ? 64 : 8;
    if (bytes.byteLength < offset) throw Error('里程计数据不完整');
    if (present) {
      pose = Array.from({length: 7}, (_, i) => view.getFloat64(8 + i * 8, true));
      if (!pose.every(Number.isFinite)) throw Error('无效的里程计位姿');
    }
  }
  if ((bytes.byteLength - offset) % 16) throw Error('飞行记录点云不完整');
  return {rows: new Float32Array(bytes, offset), pose};
}

export function playRecording(onScan, onStatus) {
  const controller = new AbortController();
  async function play() {
    try {
      const res = await fetch('/replay', {signal: controller.signal, cache: 'no-store'});
      if (!res.ok || !res.body) throw Error('飞行记录尚未就绪');
      let meta, scan = 0;
      for await (const bytes of recordingSnapshots(res.body.getReader())) {
        if (controller.signal.aborted) return;
        if (!meta) {
          meta = replayHeader(bytes);
          continue;
        }
        const {rows, pose} = decodeReplayScan(bytes, meta.version, ++scan);
        onScan(meta, rows, pose);
        if (scan === meta.scans) {
          const skipped = meta.skipped ? '有效 · 已跳过 ' + meta.skipped + ' 帧异常扫描' : '';
          onStatus('回放结束 · 共 ' + scan + ' 帧' + skipped);
          return;
        }
        onStatus('飞行记录回放 · 第 ' + scan + ' 帧');
      }
      throw Error('回放连接提前结束');
    } catch (error) {
      if (!controller.signal.aborted) onStatus(error.message + '，可点「从头重播」');
    } finally {
      controller.abort();
    }
  }
  play();
  return () => controller.abort();
}
