import test from 'node:test';
import assert from 'node:assert/strict';
import {BufferGeometry, Float32BufferAttribute, Group, Points, Ray, Vector3} from 'three';
import {parsePCD} from '../viewer/pcd.mjs';
import {pickCloudPoint} from '../viewer/manipulation.mjs';

test('选择移动缩放后的前方采样点，返回过滤无效行之前的原坐标值', () => {
  const text = 'FIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nPOINTS 4\nDATA ascii\nNaN 1 2\n100000000.125 5 2\n100000000.125 7 2\n100000001.125 5 3\n';
  const cloud = parsePCD(new TextEncoder().encode(text));
  const geom = new BufferGeometry().setAttribute('position',new Float32BufferAttribute(cloud.positions,3));
  geom.scale(.3,.3,.3);
  const points = new Points(geom), table = new Group();
  table.add(points);
  table.position.set(1,2,3);
  table.rotation.y = 1.2;
  table.scale.setScalar(4);
  const point = new Vector3().fromBufferAttribute(geom.attributes.position,0);
  const origin = points.localToWorld(point.clone().add(new Vector3(0,0,1)));
  const ray = new Ray(origin,points.localToWorld(point.clone()).sub(origin).normalize());
  const idx = pickCloudPoint(points,ray,.006);
  assert.equal(idx,0);
  assert.deepEqual(Array.from(cloud.sourceXYZ.subarray(3*idx,3*idx+3)),[100000000.125,5,2]);
  assert.equal(pickCloudPoint(points,new Ray(origin,ray.direction.clone().negate()),.006),-1);
  assert.equal(pickCloudPoint(points,new Ray(origin.clone().add(new Vector3(0,2,0)),ray.direction),.006),-1);
});

test('变换后的沙盘内外任意空间位置都能反算为原始 PCD 坐标', async () => {
  const {worldToPCD} = await import('../viewer/manipulation.mjs');
  const cloud = parsePCD(new TextEncoder().encode('FIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nPOINTS 2\nDATA ascii\n1000000000 30 -2\n1000000020 50 8\n'));
  assert.deepEqual(cloud.center,[1000000010,40,3]);
  const table = new Group(), points = new Group();
  table.add(points);
  const scale = .6 / Math.max(...cloud.extent);
  for (const zoom of [.4, 1, 8]) {
    table.scale.setScalar(zoom);
    table.position.set(1.2,-.3,2);
    table.rotation.set(.04,.8,-.06);
    for (const dx of [0,2.5,45]) {
      const tip = points.localToWorld(new Vector3(dx,1.5,-3).multiplyScalar(scale));
      const xyz = worldToPCD(points,tip,cloud.center,scale,new Vector3());
      assert.ok(xyz.distanceTo(new Vector3(1000000010+dx,43,4.5)) < 1e-7);
    }
  }
});
