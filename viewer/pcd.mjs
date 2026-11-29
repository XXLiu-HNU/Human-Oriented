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

function smallestEigenvector3(a00, a11, a22, a01, a02, a12) {
  // 3x3 symmetric Jacobi eigen-decomposition; returns unit eigenvector of smallest eigenvalue.
  const a = [a00, a01, a02, a01, a11, a12, a02, a12, a22];
  const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const pairs = [[0, 1], [0, 2], [1, 2]];
  for (let sweep = 0; sweep < 5; sweep++) {
    for (const [p, q] of pairs) {
      const apq = a[p * 3 + q];
      if (Math.abs(apq) < 1e-12) continue;
      const app = a[p * 3 + p], aqq = a[q * 3 + q];
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
      const c = 1 / Math.hypot(1, t), s = t * c;
      a[p * 3 + p] = app - t * apq;
      a[q * 3 + q] = aqq + t * apq;
      a[p * 3 + q] = a[q * 3 + p] = 0;
      const r = 3 - p - q;
      const apr = a[p * 3 + r], aqr = a[q * 3 + r];
      a[p * 3 + r] = a[r * 3 + p] = c * apr - s * aqr;
      a[q * 3 + r] = a[r * 3 + q] = s * apr + c * aqr;
      for (let i = 0; i < 3; i++) {
        const vip = v[i * 3 + p], viq = v[i * 3 + q];
        v[i * 3 + p] = c * vip - s * viq;
        v[i * 3 + q] = s * vip + c * viq;
      }
    }
  }
  let k = 0;
  if (a[4] < a[0]) k = 1;
  if (a[8] < a[k * 3 + k]) k = 2;
  let nx = v[k], ny = v[3 + k], nz = v[6 + k];
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-8)) return [0, 1, 0];
  nx /= len; ny /= len; nz /= len;
  if (Math.abs(ny) >= 0.6) {
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
  } else if (nx * 0.7 + nz * 0.7 < 0) {
    nx = -nx; ny = -ny; nz = -nz;
  }
  return [nx, ny, nz];
}

function estimateNormals(positions, count, extent) {
  const normals = new Float32Array(count * 3);
  const span = Math.max(...extent);
  if (count < 8 || !(span > 0)) {
    for (let i = 0; i < count; i++) normals[i * 3 + 1] = 1;
    return normals;
  }
  const invCell = 1 / Math.max(span / 80, 0.01);
  const pointVoxel = new Int32Array(count);
  const map = new Map();
  // Packed stats per voxel: [n, sx, sy, sz, sxx, syy, szz, sxy, sxz, syz]
  const voxels = [];
  for (let i = 0; i < count; i++) {
    const k = i * 3;
    const x = positions[k], y = positions[k + 1], z = positions[k + 2];
    const gx = Math.floor(x * invCell) + 512;
    const gy = Math.floor(y * invCell) + 512;
    const gz = Math.floor(z * invCell) + 512;
    const key = (gx * 1024 + gy) * 1024 + gz;
    let id = map.get(key);
    if (id === undefined) {
      id = voxels.length;
      map.set(key, id);
      voxels.push([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    }
    pointVoxel[i] = id;
    const v = voxels[id];
    v[0]++;
    v[1] += x; v[2] += y; v[3] += z;
    v[4] += x * x; v[5] += y * y; v[6] += z * z;
    v[7] += x * y; v[8] += x * z; v[9] += y * z;
  }
  const vNormals = new Float32Array(voxels.length * 3);
  for (let id = 0; id < voxels.length; id++) {
    const v = voxels[id];
    const n = v[0];
    if (n < 4) {
      vNormals[id * 3 + 1] = 1;
      continue;
    }
    const mx = v[1] / n, my = v[2] / n, mz = v[3] / n;
    const [nx, ny, nz] = smallestEigenvector3(
      v[4] / n - mx * mx, v[5] / n - my * my, v[6] / n - mz * mz,
      v[7] / n - mx * my, v[8] / n - mx * mz, v[9] / n - my * mz
    );
    vNormals[id * 3] = nx;
    vNormals[id * 3 + 1] = ny;
    vNormals[id * 3 + 2] = nz;
  }
  for (let i = 0; i < count; i++) {
    const src = pointVoxel[i] * 3, dst = i * 3;
    normals[dst] = vNormals[src];
    normals[dst + 1] = vNormals[src + 1];
    normals[dst + 2] = vNormals[src + 2];
  }
  return normals;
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
  let lowI = minI, highI = maxI;
  if (count >= 20 && maxI > minI) {
    const step = Math.max(1, Math.floor(count / 8192));
    const sample = [];
    for (let i = 0; i < count; i += step) {
      if (Number.isFinite(brightness[i])) sample.push(brightness[i]);
    }
    if (sample.length >= 20) {
      sample.sort((a, b) => a - b);
      const p2 = sample[Math.floor(sample.length * 0.02)];
      const p98 = sample[Math.floor(sample.length * 0.98)];
      if (p98 > p2) { lowI = p2; highI = p98; }
    }
  }

  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const k = i * 3;
    // PCD Z-up → WebXR Y-up, preserving handedness.
    positions[k] = raw[k] - mid[0];
    positions[k + 1] = raw[k + 2] - mid[2];
    positions[k + 2] = mid[1] - raw[k + 1];
    brightness[i] = Number.isFinite(brightness[i]) && highI > lowI
      ? Math.min(1, Math.max(0, (brightness[i] - lowI) / (highI - lowI))) : 0.75;
  }
  const normals = estimateNormals(positions, count, extent);
  return {positions, normals, center: mid, sourceXYZ: raw.subarray(0, count * 3), brightness: brightness.subarray(0, count), count, extent, encoding};
}
