import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Group} from 'three';
import {createHoloCloudLayer} from '../viewer/holo-cloud.mjs';
import {parsePCD} from '../viewer/pcd.mjs';

test('全息点云用单顶点实例绘制，保留每个采样的坐标和属性', () => {
  const parent = new Group();
  const layer = createHoloCloudLayer(parent);
  layer.setModel({
    meta: {}, count: 2, stride: 10,
    floats: new Float32Array([
      11, 23, 32, 0, 1, 0, 0.5, 1, 0, 0.25,
      14, 19, 33, 0, -1, 0, 1, 0.5, 0.25, 0.125
    ])
  }, [10, 20, 30], 0.5);
  const {geometry} = parent.getObjectByProperty('isPoints', true);
  assert.equal(geometry.isInstancedBufferGeometry, true);
  assert.deepEqual(Array.from(geometry.getAttribute('position').array), [0, 0, 0]);
  assert.equal(geometry.instanceCount, 2);
  for (const [name, values] of [
    ['aCenter', [1, 2, -3, 4, 3, 1]],
    ['aNormal', [0, 0, -1, 0, 0, 1]],
    ['aGeom', [0.5, 1, 0, 0.25, 1, 0.5, 0.25, 0.125]]
  ]) {
    const attribute = geometry.getAttribute(name);
    assert.equal(attribute.meshPerAttribute, 1);
    assert.deepEqual(Array.from(attribute.array), values);
  }
  // Frustum culling must use the actual scan bounds, even for an off-centre scan.
  assert.ok(geometry.boundingSphere.radius >= 2.54);
  assert.deepEqual(geometry.boundingSphere.center.toArray(), [2.5, 2.5, -1]);
  layer.clear();
});

test('大地图在 XR 中均匀抽样，退出后恢复完整点云', () => {
  const count = 240000;
  const floats = new Float32Array(count * 10);
  for (let i = 0; i < count; i++) {
    floats[i * 10] = i;
    floats[i * 10 + 7] = i;
  }
  const parent = new Group();
  const layer = createHoloCloudLayer(parent);
  layer.setModel({meta: {}, count, stride: 10, floats}, [0, 0, 0], 1);
  layer.setVisible(true);
  const {geometry} = parent.getObjectByProperty('isPoints', true);
  layer.update(true, 1 / 90, 1920);
  assert.equal(geometry.instanceCount, 120000);
  const centers = geometry.getAttribute('aCenter');
  const attrs = geometry.getAttribute('aGeom');
  for (let i = 0; i < geometry.instanceCount; i++) {
    assert.equal(centers.getX(i), i * 2);
    assert.equal(attrs.getY(i), centers.getX(i));
  }
  layer.update(false, 1 / 60, 720);
  assert.equal(geometry.instanceCount, count);
  const ids = new Set();
  for (let i = 0; i < count; i++) ids.add(centers.getX(i));
  assert.equal(ids.size, count);
  layer.clear();
});

test('任意本地 PCD 解析后可直接以全息点云渲染，不依赖预烘焙文件', () => {
  const cloud = parsePCD(readFileSync('maps/field-20261127.pcd'));
  assert.equal(cloud.count, 35488);
  assert.equal(cloud.holoGeom.length, cloud.count * 4);
  const parent = new Group();
  const layer = createHoloCloudLayer(parent);
  assert.equal(layer.setFromCloud(cloud, 0.02), true);
  assert.equal(layer.hasModel, true);
  const {geometry} = parent.getObjectByProperty('isPoints', true);
  assert.equal(geometry.isInstancedBufferGeometry, true);
  assert.equal(geometry.instanceCount, cloud.count);
  layer.clear();
});

test('带 RGB 的彩色 PCD 与预烘焙 hcloud 自动启用真彩实景模式并上传归一化颜色属性', () => {
  const payload = Buffer.alloc(16);
  payload.writeFloatLE(1, 0); payload.writeFloatLE(2, 4); payload.writeFloatLE(3, 8);
  payload.writeUInt32LE((220 << 16) | (140 << 8) | 60, 12);
  const hdr = Buffer.from('FIELDS x y z rgb\nSIZE 4 4 4 4\nTYPE F F F F\nPOINTS 1\nDATA binary\n');
  const cloud = parsePCD(Buffer.concat([hdr, payload]));

  const parent = new Group();
  const layer = createHoloCloudLayer(parent);
  assert.equal(layer.setFromCloud(cloud, 1), true);
  assert.equal(layer.hasRGB, true);
  assert.equal(layer.preset, 'real');
  const {geometry} = parent.getObjectByProperty('isPoints', true);
  const colorAttr = geometry.getAttribute('aColor');
  assert.equal(colorAttr.normalized, true);
  assert.deepEqual([...colorAttr.array], [220, 140, 60]);
  layer.clear();
});
