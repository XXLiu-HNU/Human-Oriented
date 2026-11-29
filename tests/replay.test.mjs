import test from 'node:test';
import assert from 'node:assert/strict';
import {recordingSnapshots} from '../viewer/live.mjs';

async function unpack(chunks) {
  const reader = new ReadableStream({
    start(controller) {
      for (const bytes of chunks) controller.enqueue(Uint8Array.from(bytes));
      controller.close();
    }
  }).getReader();
  const frames = [];
  for await (const buffer of recordingSnapshots(reader)) {
    frames.push([...new Uint8Array(structuredClone(buffer, {transfer: [buffer]}))]);
  }
  return frames;
}

test('回放快照支持拆分的长度头、跨块的帧以及同块内多帧', async () => {
  assert.deepEqual(await unpack([[3], [0, 0], [0, 5], [6, 7, 2, 0, 0, 0, 8, 9]]), [[5, 6, 7], [8, 9]]);
});

test('截断和无效长度不会被当成一次正常结束的回放', async () => {
  for (const bytes of [[3, 0], [3, 0, 0, 0, 5], [0, 0, 0, 0], [1, 0, 0, 128]]) {
    await assert.rejects(unpack([bytes]), /回放/);
  }
});

test('逐扫描累积保留早期点和固定坐标，越界包不会覆盖已显示的地图', async () => {
  const {createReplayMap} = await import('../viewer/replay-map.mjs');
  const map = createReplayMap({min: [0, 0, 0], max: [6, 2, 2], capacity: 3, intensity: [0, 10]});
  const add = xs => map.append(Float32Array.from(xs.flatMap(x => [x, 1, 1, 5])));
  const position = map.geometry.attributes.position;
  add([1]);
  const x = position.getX(0);
  assert.equal(map.geometry.drawRange.count, 1);
  add([]);
  add([2, 3]);
  assert.equal(position.getX(0), x);
  assert.equal(map.geometry.drawRange.count, 3);
  assert.throws(() => add([4]), /超出/);
  assert.deepEqual([...map.sourceXYZ], [1, 1, 1, 2, 1, 1, 3, 1, 1]);
  assert.equal(position.getX(0), x);
  assert.equal(map.geometry.attributes.brightness.getX(0), .5);
});

test('回放取点时跳过尚未写入的缓冲区', async () => {
  const {createReplayMap} = await import('../viewer/replay-map.mjs');
  const {pickCloudPoint} = await import('../viewer/manipulation.mjs');
  const {Points, Ray, Vector3} = await import('three');
  const map = createReplayMap({min: [0, 0, 0], max: [4, 4, 4], capacity: 3, intensity: [0, 1]});
  map.append([4, 2, 2, 1]);
  const throughOrigin = new Ray(new Vector3(0, 0, 1), new Vector3(0, 0, -1));
  assert.equal(pickCloudPoint(new Points(map.geometry), throughOrigin, .01), -1);
});

test('带里程计的回放帧保留双精度位姿和点云边界，缺测时隐藏无人机', async () => {
  const {decodeReplayScan} = await import('../viewer/live.mjs');
  const bytes = new ArrayBuffer(80), v = new DataView(bytes);
  const pose = [100000.0001, -2, 3, 0, 0, 0, 1];
  v.setUint32(0, 2, true);
  v.setUint32(4, 1, true);
  pose.forEach((n, i) => v.setFloat64(8 + 8 * i, n, true));
  new Float32Array(bytes, 64).set([1, 2, 3, 4]);
  const scan = decodeReplayScan(bytes, 3, 2);
  assert.deepEqual(scan.pose, pose);
  assert.deepEqual([...scan.rows], [1, 2, 3, 4]);
  assert.throws(() => decodeReplayScan(bytes.slice(0, 60), 3, 2));
  v.setUint32(4, 0, true);
  assert.equal(decodeReplayScan(bytes.slice(0, 8), 3, 2).pose, null);
});

test('无人机位置与点云共用中心、轴向和缩放，航向绕竖直轴旋转', async () => {
  const {placeDrone} = await import('../viewer/drone.mjs');
  const {Group, Vector3} = await import('three');
  const g = new Group(), half = Math.sqrt(.5);
  placeDrone(g, [3, 5, 7, 0, 0, half, half], [1, 2, 3], .1);
  assert.ok(g.position.distanceTo(new Vector3(.2, .4, -.3)) < 1e-9);
  assert.ok(new Vector3(0, -1, 0).applyQuaternion(g.quaternion).distanceTo(new Vector3(0, 0, -1)) < 1e-9);
});

test('全图和局部视图中，250 mm 轴距始终使用点云的米制比例', async () => {
  const {placeDrone} = await import('../viewer/drone.mjs');
  const {Group, Vector3} = await import('three');
  const table = new Group(), drone = new Group();
  table.add(drone);
  table.scale.setScalar(2);
  for (const scale of [.6 / 125, .1, 1]) {
    placeDrone(drone, [1, 2, 3, 0, 0, 0, 1], [1, 2, 3], scale);
    const a = drone.localToWorld(new Vector3(-.125, 0, 0));
    const b = drone.localToWorld(new Vector3(.125, 0, 0));
    assert.ok(Math.abs(a.distanceTo(b) - .25 * scale * table.scale.x) < 1e-9);
  }
});
