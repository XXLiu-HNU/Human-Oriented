import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parsePCD} from '../viewer/pcd.mjs';

const file = (header, payload) => Buffer.concat([Buffer.from(header + '\n'), Buffer.from(payload)]);
const base = 'FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 2\nHEIGHT 1';

test('实测 PCD 以 POINTS 为准，允许 WIDTH 和 HEIGHT 均为零', async () => {
  const cloud = parsePCD(await readFile(new URL('../maps/field-20261127.pcd', import.meta.url)));
  assert.equal(cloud.count, 35488);
  assert.equal(cloud.positions.length, cloud.count * 3);
  assert.ok(Math.abs(cloud.extent[0] - 60.71565) < 0.001);
  assert.ok(cloud.brightness.every(x => x >= 0 && x <= 1));
});

test('ASCII 支持重排字段、COUNT、无强度、无效点和大坐标', () => {
  const data = file('FIELDS z hist x y\nTYPE F F F F\nSIZE 8 4 8 8\nCOUNT 1 2 1 1\nPOINTS 3\nDATA ascii',
    '4 0 0 900000000.1 8\n5 0 0 nan 9\n6 0 0 900000000.2 10\n');
  const cloud = parsePCD(data);
  assert.equal(cloud.count, 2);
  assert.ok(Math.abs(cloud.extent[0] - 0.1) < 1e-6);
  assert.deepEqual([...cloud.positions].filter((_, i) => i % 3 !== 0), [-1, 1, 1, -1]);
});

test('PCL binary_compressed 采用字段分块布局', () => {
  const fields = Buffer.alloc(24);
  [1, 3, 2, 5, 8, 12].forEach((n, i) => fields.writeFloatLE(n, i * 4));
  const sizes = Buffer.alloc(8);
  sizes.writeUInt32LE(25);
  sizes.writeUInt32LE(24, 4);
  const cloud = parsePCD(file(base + '\nDATA binary_compressed', Buffer.concat([sizes, Buffer.from([23]), fields])));
  assert.deepEqual(cloud.extent, [2, 3, 4]);
});

test('明确拒绝残缺记录', () => {
  assert.throws(() => parsePCD(file(base + '\nDATA binary', Buffer.alloc(12))), /长度/);
  assert.throws(() => parsePCD(file(base + '\nDATA ascii', '1 2 3\n')), /点数/);
  assert.throws(() => parsePCD(file(base + '\nDATA binary_compressed', Buffer.alloc(8))), /长度/);
});

test('支持 FAST-LIVO2 / PCL 打包 rgb、rgba（含 0xFF Alpha 防 NaN 损坏）及分通道颜色', () => {
  // Binary TYPE F with 0xFF alpha (IEEE-754 NaN bit pattern): must preserve exact R, G, B bytes
  const binPayload = Buffer.alloc(32);
  binPayload.writeFloatLE(1, 0); binPayload.writeFloatLE(2, 4); binPayload.writeFloatLE(3, 8);
  binPayload.writeUInt32LE(0xffcc6633, 12); // A=255, R=0xcc(204), G=0x66(102), B=0x33(51)
  binPayload.writeFloatLE(4, 16); binPayload.writeFloatLE(5, 20); binPayload.writeFloatLE(6, 24);
  binPayload.writeUInt32LE(0x001188ff, 28); // A=0, R=0x11(17), G=0x88(136), B=0xff(255)
  const binCloud = parsePCD(file('FIELDS x y z rgba\nSIZE 4 4 4 4\nTYPE F F F F\nPOINTS 2\nDATA binary', binPayload));
  assert.equal(binCloud.hasRGB, true);
  assert.deepEqual([...binCloud.colors], [204, 102, 51, 17, 136, 255]);

  // ASCII TYPE F packed float RGB
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  u32[0] = (40 << 16) | (180 << 8) | 95;
  const asciiCloud = parsePCD(file(
    'FIELDS x y z rgb\nSIZE 4 4 4 4\nTYPE F F F F\nPOINTS 1\nDATA ascii',
    `1.5 -2.5 0.5 ${f32[0]}\n`
  ));
  assert.equal(asciiCloud.hasRGB, true);
  assert.deepEqual([...asciiCloud.colors], [40, 180, 95]);

  // Split U1 r g b channels
  const splitCloud = parsePCD(file(
    'FIELDS x y z r g b\nSIZE 4 4 4 1 1 1\nTYPE F F F U U U\nPOINTS 1\nDATA ascii',
    '0 0 1 250 120 30\n'
  ));
  assert.equal(splitCloud.hasRGB, true);
  assert.deepEqual([...splitCloud.colors], [250, 120, 30]);
});
