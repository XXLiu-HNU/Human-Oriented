import {BufferGeometry, BufferAttribute, DynamicDrawUsage, Sphere, Vector3} from 'three';

// The bridge sizes the buffer for the complete map and sends each voxel once.
export function createReplayMap(meta) {
  const {min, max, capacity, intensity} = meta;
  const extent = max.map((v, i) => v - min[i]);
  const center = min.map((v, i) => v + extent[i] / 2);
  const scale = .6 / Math.max(5, ...extent);
  const sourceXYZ = new Float32Array(capacity * 3);
  const position = new BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
  const brightness = new BufferAttribute(new Float32Array(capacity), 1).setUsage(DynamicDrawUsage);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', position);
  geometry.setAttribute('brightness', brightness);
  geometry.boundingSphere = new Sphere(new Vector3(), Math.hypot(...extent) * scale / 2);
  geometry.setDrawRange(0, 0);
  let next = 0;
  function markChanged(attr, start, count) {
    const stride = attr.itemSize;
    if (attr.updateRanges.length >= 32) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, capacity * stride);
    } else {
      attr.addUpdateRange(start * stride, count * stride);
    }
    attr.needsUpdate = true;
  }
  function append(rows) {
    const start = next, count = rows.length / 4;
    if (!count) return;
    if (!Number.isInteger(count) || next + count > capacity) throw Error('累计地图超出声明的点数');
    for (let i = 0; i < rows.length; i += 4) {
      const x = rows[i], y = rows[i + 1], z = rows[i + 2], value = rows[i + 3];
      const j = next * 3;
      sourceXYZ[j] = x;
      sourceXYZ[j + 1] = y;
      sourceXYZ[j + 2] = z;
      position.setXYZ(next, (x - center[0]) * scale, (z - center[2]) * scale, (center[1] - y) * scale);
      brightness.setX(next, Number.isFinite(value) && intensity[1] > intensity[0]
        ? Math.min(1, Math.max(0, (value - intensity[0]) / (intensity[1] - intensity[0]))) : .75);
      next++;
    }
    geometry.setDrawRange(0, next);
    markChanged(position, start, count);
    markChanged(brightness, start, count);
  }
  return {geometry, sourceXYZ, extent, center, scale, append};
}
