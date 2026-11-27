export const MAX_BYTES = 128 * 1024 * 1024;
const MAX_POINTS = 2_000_000;
const readers = {
  F4: 'getFloat32', F8: 'getFloat64', I1: 'getInt8', I2: 'getInt16', I4: 'getInt32',
  U1: 'getUint8', U2: 'getUint16', U4: 'getUint32'
};

function header(bytes) {
  const text = new TextDecoder('ascii').decode(bytes.subarray(0, 65536));
  const end = /^DATA[ \t]+(ascii|binary|binary_compressed)[ \t]*\r?\n/im.exec(text);
  if (!end) throw Error('无法识别 PCD 文件头或 DATA 编码');
  const lines = {};
  for (const line of text.slice(0, end.index).split('\n')) {
    const [key, ...values] = line.split('#')[0].trim().split(/\s+/);
    lines[key.toUpperCase()] = values;
  }
  const names = lines.FIELDS ?? lines.FIELD;
  if (!names || !['x','y','z'].every(k => names.includes(k))) throw Error('缺少 x、y 或 z 字段');
  const points = Number(lines.POINTS?.[0] ?? (Number(lines.WIDTH) * Number(lines.HEIGHT)));
  if (!Number.isSafeInteger(points) || points < 1 || points > MAX_POINTS) throw Error('点数必须在 1 至 200 万之间');
  let stride = 0, columns = 0;
  const fields = {};
  names.forEach((name, i) => {
    const size = Number(lines.SIZE?.[i]), count = Number(lines.COUNT ? lines.COUNT[i] : 1);
    const type = lines.TYPE?.[i]?.toUpperCase();
    const read = readers[type + size];
    if (!read || !Number.isSafeInteger(count) || count < 1) throw Error('不支持的 PCD 字段类型或 COUNT');
    fields[name] = {offset: stride, column: columns, width: size * count, read};
    stride += size * count;
    columns += count;
  });
  return {fields, points, stride, columns, encoding: end[1].toLowerCase(), offset: end.index + end[0].length};
}

function decompress(input, length) {
  const output = new Uint8Array(length);
  let src = 0, dst = 0;
  while (src < input.length) {
    const control = input[src++];
    if (control < 32) {
      const run = control + 1;
      if (src + run > input.length || dst + run > length) throw Error('PCD 压缩数据损坏');
      output.set(input.subarray(src, src + run), dst);
      src += run;
      dst += run;
    } else {
      let run = control >> 5;
      if (run === 7) run += input[src++];
      let from = dst - ((control & 31) << 8) - 1 - input[src++];
      run += 2;
      if (src > input.length || from < 0 || dst + run > length) throw Error('PCD 压缩数据损坏');
      while (run-- > 0) output[dst++] = output[from++];
    }
  }
  if (dst !== length) throw Error('PCD 解压长度不符');
  return output;
}

export function parsePCD(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > MAX_BYTES) throw Error('单个文件上限为 128 MiB');
  const {fields, points, stride, columns, encoding, offset} = header(bytes);
  let body = bytes.subarray(offset);
  const raw = new Float64Array(points * 3);
  const brightness = new Float32Array(points);
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  let count = 0, minI = Infinity, maxI = -Infinity;
  function append(x, y, z, intensity) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const values = [x, y, z];
    for (let axis = 0; axis < 3; axis++) {
      raw[count * 3 + axis] = values[axis];
      low[axis] = Math.min(low[axis], values[axis]);
      high[axis] = Math.max(high[axis], values[axis]);
    }
    brightness[count++] = intensity;
    if (Number.isFinite(intensity)) {
      minI = Math.min(minI, intensity);
      maxI = Math.max(maxI, intensity);
    }
  }

  if (encoding === 'ascii') {
    const text = new TextDecoder().decode(body);
    let rows = 0;
    for (const match of text.matchAll(/[^\r\n]+/g)) {
      const line = match[0].trim();
      if (!line || line.startsWith('#')) continue;
      const row = line.split(/\s+/);
      if (row.length !== columns || ++rows > points) throw Error('ASCII 记录的字段数或点数不符');
      append(+row[fields.x.column], +row[fields.y.column], +row[fields.z.column], +row[fields.intensity?.column]);
    }
    if (rows !== points) throw Error('ASCII 记录与声明点数不符');
  } else {
    const compressed = encoding === 'binary_compressed';
    if (compressed) {
      if (body.length < 8) throw Error('PCD 压缩数据长度不足');
      const sizes = new DataView(body.buffer, body.byteOffset, 8);
      const packed = sizes.getUint32(0, true), unpacked = sizes.getUint32(4, true);
      if (packed !== body.length - 8 || unpacked !== stride * points || unpacked > MAX_BYTES) {
        throw Error('PCD 压缩块长度不符或超过 128 MiB');
      }
      body = decompress(body.subarray(8), unpacked);
    }
    if (body.length !== stride * points) throw Error('二进制数据长度与声明点数不符');
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const read = (field, row) => view[field.read](compressed
      ? field.offset * points + row * field.width : row * stride + field.offset, true);
    for (let row = 0; row < points; row++) {
      append(read(fields.x, row), read(fields.y, row), read(fields.z, row),
        fields.intensity ? read(fields.intensity, row) : NaN);
    }
  }

  if (!count) throw Error('文件中没有有效的三维坐标');
  const extent = high.map((v, i) => v - low[i]);
  const mid = extent.map((v, i) => low[i] + v / 2);
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const k = i * 3;
    // PCD Z-up → WebXR Y-up, preserving handedness.
    positions[k] = raw[k] - mid[0];
    positions[k + 1] = raw[k + 2] - mid[2];
    positions[k + 2] = mid[1] - raw[k + 1];
    brightness[i] = Number.isFinite(brightness[i]) && maxI > minI
      ? Math.min(1, Math.max(0, (brightness[i] - minI) / (maxI - minI))) : 0.75;
  }
  return {positions, center: mid, sourceXYZ: raw.subarray(0, count * 3), brightness: brightness.subarray(0, count), count, extent, encoding};
}
