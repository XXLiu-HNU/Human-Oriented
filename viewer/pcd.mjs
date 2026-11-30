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
  const rawNames = lines.FIELDS ?? lines.FIELD;
  const lowerNames = rawNames?.map(n => n.toLowerCase());
  if (!lowerNames || !['x','y','z'].every(k => lowerNames.includes(k))) throw Error('缺少 x、y 或 z 字段');
  const points = Number(lines.POINTS?.[0] ?? (Number(lines.WIDTH) * Number(lines.HEIGHT)));
  if (!Number.isSafeInteger(points) || points < 1 || points > MAX_POINTS) throw Error('点数必须在 1 至 200 万之间');
  let stride = 0, columns = 0;
  const fields = {};
  lowerNames.forEach((name, i) => {
    const size = Number(lines.SIZE?.[i]), count = Number(lines.COUNT ? lines.COUNT[i] : 1);
    const type = lines.TYPE?.[i]?.toUpperCase();
    const read = readers[type + size];
    if (!read || !Number.isSafeInteger(count) || count < 1) throw Error('不支持的 PCD 字段类型或 COUNT');
    fields[name] = {offset: stride, column: columns, width: size * count, size, count, type, read};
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
  const l0 = Math.max(0, a[0]), l1 = Math.max(0, a[4]), l2 = Math.max(0, a[8]);
  const lMin = Math.max(0, a[k * 3 + k]);
  const lSum = l0 + l1 + l2;
  const scatter = lSum > 1e-10 ? Math.min(1, Math.max(0, (3 * lMin) / lSum)) : 0;
  let nx = v[k], ny = v[3 + k], nz = v[6 + k];
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-8)) return [0, 1, 0, scatter];
  nx /= len; ny /= len; nz /= len;
  if (Math.abs(ny) >= 0.6) {
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
  } else if (nx * 0.7 + nz * 0.7 < 0) {
    nx = -nx; ny = -ny; nz = -nz;
  }
  return [nx, ny, nz, scatter];
}

function estimateGeometry(positions, brightness, count, extent) {
  const normals = new Float32Array(count * 3);
  const holoGeom = new Float32Array(count * 4);
  const span = Math.max(...extent);
  const defaultRadius = Math.max(0.04, span / 320);
  if (count < 8 || !(span > 0)) {
    for (let i = 0; i < count; i++) {
      normals[i * 3 + 1] = 1;
      const g = i * 4;
      holoGeom[g] = 0.85;
      holoGeom[g + 1] = brightness[i];
      holoGeom[g + 2] = 0;
      holoGeom[g + 3] = defaultRadius;
    }
    return {normals, holoGeom};
  }
  const cellSize = Math.max(span / 80, 0.01);
  const invCell = 1 / cellSize;
  const pointVoxel = new Int32Array(count);
  const map = new Map();
  // Packed stats per voxel: [n, sx, sy, sz, sxx, syy, szz, sxy, sxz, syz]
  const voxels = [];

  // 2D XZ sky-visibility height grid for O(N) point-level Ambient Occlusion (AO)
  const aoCell = Math.max(span / 180, 0.08);
  const invAoCell = 1 / aoCell;
  const colMaxY = new Map();
  const pointCol = new Int32Array(count);
  let yLo = Infinity, yHi = -Infinity;

  for (let i = 0; i < count; i++) {
    const k = i * 3;
    const x = positions[k], y = positions[k + 1], z = positions[k + 2];
    if (y < yLo) yLo = y;
    if (y > yHi) yHi = y;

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

    const ax = Math.floor(x * invAoCell) + 2048;
    const az = Math.floor(z * invAoCell) + 2048;
    const aKey = ax * 4096 + az;
    pointCol[i] = aKey;
    const prevY = colMaxY.get(aKey);
    if (prevY === undefined || y > prevY) colMaxY.set(aKey, y);
  }

  const vNormals = new Float32Array(voxels.length * 3);
  const vScatter = new Float32Array(voxels.length);
  const vRadius = new Float32Array(voxels.length);
  const minR = Math.max(0.03, span / 650);
  const maxR = Math.max(0.12, span / 180);

  for (let id = 0; id < voxels.length; id++) {
    const v = voxels[id];
    const n = v[0];
    // Approximate local spacing inside voxel
    vRadius[id] = Math.min(maxR, Math.max(minR, (cellSize * 0.65) / Math.cbrt(Math.max(1, n))));
    if (n < 4) {
      vNormals[id * 3 + 1] = 1;
      vScatter[id] = 0.25;
      continue;
    }
    const mx = v[1] / n, my = v[2] / n, mz = v[3] / n;
    const [nx, ny, nz, sc] = smallestEigenvector3(
      v[4] / n - mx * mx, v[5] / n - my * my, v[6] / n - mz * mz,
      v[7] / n - mx * my, v[8] / n - mx * mz, v[9] / n - my * mz
    );
    vNormals[id * 3] = nx;
    vNormals[id * 3 + 1] = ny;
    vNormals[id * 3 + 2] = nz;
    vScatter[id] = sc;
  }

  const aoDecay = Math.max(1.8, (yHi - yLo) * 0.28);
  for (let i = 0; i < count; i++) {
    const vid = pointVoxel[i];
    const src = vid * 3, dst = i * 3, g = i * 4;
    normals[dst] = vNormals[src];
    normals[dst + 1] = vNormals[src + 1];
    normals[dst + 2] = vNormals[src + 2];

    const above = Math.max(0, (colMaxY.get(pointCol[i]) ?? positions[dst + 1]) - positions[dst + 1]);
    const ao = Math.min(1, Math.max(0.32, 0.36 + 0.64 * Math.exp(-above / aoDecay)));
    holoGeom[g] = ao;
    holoGeom[g + 1] = Math.pow(Math.min(1, Math.max(0, brightness[i])), 0.78);
    holoGeom[g + 2] = vScatter[vid];
    holoGeom[g + 3] = vRadius[vid];
  }
  return {normals, holoGeom};
}

export function parsePCD(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > MAX_BYTES) throw Error('单个文件上限为 128 MiB');
  const {fields, points, stride, columns, encoding, offset} = header(bytes);
  let body = bytes.subarray(offset);
  const packedColorField = (fields.rgb?.width === 4 && fields.rgb.count === 1 ? fields.rgb : null) ||
    (fields.rgba?.width === 4 && fields.rgba.count === 1 ? fields.rgba : null);
  const splitR = fields.r || fields.red;
  const splitG = fields.g || fields.green;
  const splitB = fields.b || fields.blue;
  const hasSplitRGB = !!(splitR && splitG && splitB && splitR.count === 1 && splitG.count === 1 && splitB.count === 1);
  const hasColor = !!(packedColorField || hasSplitRGB);

  const raw = new Float64Array(points * 3);
  const brightness = new Float32Array(points);
  const rgbBytes = hasColor ? new Uint8Array(points * 3) : null;
  let maxChannel = 0;
  const f32Scratch = new Float32Array(1);
  const u32Scratch = new Uint32Array(f32Scratch.buffer);

  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  let count = 0, minI = Infinity, maxI = -Infinity;
  function append(x, y, z, intensity, r = 0, g = 0, b = 0) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const values = [x, y, z];
    for (let axis = 0; axis < 3; axis++) {
      raw[count * 3 + axis] = values[axis];
      low[axis] = Math.min(low[axis], values[axis]);
      high[axis] = Math.max(high[axis], values[axis]);
    }
    if (rgbBytes) {
      const c = count * 3;
      rgbBytes[c] = r;
      rgbBytes[c + 1] = g;
      rgbBytes[c + 2] = b;
      if (!Number.isFinite(intensity)) {
        intensity = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      }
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
    const rawFloats = hasSplitRGB && splitR.type === 'F' ? [] : null;
    for (const match of text.matchAll(/[^\r\n]+/g)) {
      const line = match[0].trim();
      if (!line || line.startsWith('#')) continue;
      const row = line.split(/\s+/);
      if (row.length !== columns || ++rows > points) throw Error('ASCII 记录的字段数或点数不符');
      let r = 0, g = 0, b = 0;
      if (packedColorField) {
        const val = +row[packedColorField.column];
        let bits = 0;
        if (packedColorField.type === 'F') {
          f32Scratch[0] = val;
          bits = u32Scratch[0];
        } else {
          bits = val >>> 0;
        }
        r = (bits >>> 16) & 0xff;
        g = (bits >>> 8) & 0xff;
        b = bits & 0xff;
      } else if (hasSplitRGB) {
        const rv = +row[splitR.column], gv = +row[splitG.column], bv = +row[splitB.column];
        if (rawFloats) {
          maxChannel = Math.max(maxChannel, rv, gv, bv);
          rawFloats.push(rv, gv, bv);
        } else {
          r = Math.min(255, Math.max(0, Math.round(rv)));
          g = Math.min(255, Math.max(0, Math.round(gv)));
          b = Math.min(255, Math.max(0, Math.round(bv)));
        }
      }
      append(+row[fields.x.column], +row[fields.y.column], +row[fields.z.column],
        fields.intensity ? +row[fields.intensity.column] : NaN, r, g, b);
    }
    if (rows !== points) throw Error('ASCII 记录与声明点数不符');
    if (rawFloats && rgbBytes) {
      const scale = maxChannel <= 1.001 ? 255 : 1;
      for (let i = 0; i < count * 3; i++) {
        rgbBytes[i] = Math.min(255, Math.max(0, Math.round(rawFloats[i] * scale)));
      }
    }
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
    const bytePos = (field, row) => compressed
      ? field.offset * points + row * field.width : row * stride + field.offset;
    const read = (field, row) => view[field.read](bytePos(field, row), true);
    const rawFloats = hasSplitRGB && splitR.type === 'F' ? new Float32Array(points * 3) : null;
    for (let row = 0; row < points; row++) {
      let r = 0, g = 0, b = 0;
      if (packedColorField) {
        // Read raw 32-bit word directly so 0xFFRRGGBB (RGBA alpha=255) never suffers Float32 NaN canonicalization.
        const bits = view.getUint32(bytePos(packedColorField, row), true);
        r = (bits >>> 16) & 0xff;
        g = (bits >>> 8) & 0xff;
        b = bits & 0xff;
      } else if (hasSplitRGB) {
        const rv = read(splitR, row), gv = read(splitG, row), bv = read(splitB, row);
        if (rawFloats) {
          const prevCount = count;
          append(read(fields.x, row), read(fields.y, row), read(fields.z, row),
            fields.intensity ? read(fields.intensity, row) : NaN, 0, 0, 0);
          if (count > prevCount) {
            const c = prevCount * 3;
            rawFloats[c] = rv; rawFloats[c + 1] = gv; rawFloats[c + 2] = bv;
            maxChannel = Math.max(maxChannel, rv, gv, bv);
          }
          continue;
        }
        r = Math.min(255, Math.max(0, Math.round(rv)));
        g = Math.min(255, Math.max(0, Math.round(gv)));
        b = Math.min(255, Math.max(0, Math.round(bv)));
      }
      append(read(fields.x, row), read(fields.y, row), read(fields.z, row),
        fields.intensity ? read(fields.intensity, row) : NaN, r, g, b);
    }
    if (rawFloats && rgbBytes) {
      const scale = maxChannel <= 1.001 ? 255 : 1;
      for (let i = 0; i < count; i++) {
        const c = i * 3;
        const r = Math.min(255, Math.max(0, Math.round(rawFloats[c] * scale)));
        const g = Math.min(255, Math.max(0, Math.round(rawFloats[c + 1] * scale)));
        const b = Math.min(255, Math.max(0, Math.round(rawFloats[c + 2] * scale)));
        rgbBytes[c] = r; rgbBytes[c + 1] = g; rgbBytes[c + 2] = b;
        if (!fields.intensity) {
          const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          brightness[i] = lum;
          minI = Math.min(minI, lum);
          maxI = Math.max(maxI, lum);
        }
      }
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
  const {normals, holoGeom} = estimateGeometry(positions, brightness, count, extent);
  const colors = rgbBytes ? rgbBytes.subarray(0, count * 3) : null;
  return {positions, normals, holoGeom, colors, hasRGB: !!colors, center: mid, sourceXYZ: raw.subarray(0, count * 3), brightness: brightness.subarray(0, count), count, extent, encoding};
}
