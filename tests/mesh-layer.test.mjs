import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import * as T from 'three';
import {parsePCD} from '../viewer/pcd.mjs';
import {parseGLBMesh, buildSurfaceMeshFromCloud, createMeshLayer} from '../viewer/mesh-layer.mjs';

function makeTestGLB({hasRGB = true} = {}) {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const col = new Uint8Array([255, 64, 32, 240, 32, 255, 64, 240, 32, 64, 255, 240]);
  const idx = new Uint32Array([0, 1, 2]);

  const binLen = pos.byteLength + nrm.byteLength + col.byteLength + idx.byteLength; // 36+36+12+12 = 96 (4-byte aligned)
  const gltf = {
    asset: {version: '2.0', extras: {hasRGB, pcdCenter: [1, 2, 3]}},
    meshes: [{primitives: [{attributes: {POSITION: 0, NORMAL: 1, COLOR_0: 2}, indices: 3}]}],
    buffers: [{byteLength: binLen}],
    bufferViews: [
      {buffer: 0, byteOffset: 0, byteLength: 36},
      {buffer: 0, byteOffset: 36, byteLength: 36},
      {buffer: 0, byteOffset: 72, byteLength: 12},
      {buffer: 0, byteOffset: 84, byteLength: 12}
    ],
    accessors: [
      {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'},
      {bufferView: 1, componentType: 5126, count: 3, type: 'VEC3'},
      {bufferView: 2, componentType: 5121, normalized: true, count: 3, type: 'VEC4'},
      {bufferView: 3, componentType: 5125, count: 3, type: 'SCALAR'}
    ]
  };
  let jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const pad = (-jsonBytes.length) & 3;
  if (pad) {
    const padded = new Uint8Array(jsonBytes.length + pad);
    padded.set(jsonBytes);
    padded.fill(0x20, jsonBytes.length);
    jsonBytes = padded;
  }

  const totalLen = 12 + 8 + jsonBytes.length + 8 + binLen;
  const buf = new ArrayBuffer(totalLen);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8.set([0x67, 0x6C, 0x54, 0x46], 0); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4E4F534A, true); // 'JSON'
  u8.set(jsonBytes, 20);
  const binStart = 20 + jsonBytes.length;
  view.setUint32(binStart, binLen, true);
  view.setUint32(binStart + 4, 0x004E4942, true); // 'BIN\0'
  u8.set(new Uint8Array(pos.buffer), binStart + 8);
  u8.set(new Uint8Array(nrm.buffer), binStart + 44);
  u8.set(col, binStart + 80);
  u8.set(new Uint8Array(idx.buffer), binStart + 92);
  return buf;
}

test('parseGLBMesh 解析二进制彩色与无色 GLB 网格并自动匹配着色风格', () => {
  const rgbParsed = parseGLBMesh(makeTestGLB({hasRGB: true}));
  assert.equal(rgbParsed.vertexCount, 3);
  assert.equal(rgbParsed.triangleCount, 1);
  assert.equal(rgbParsed.meta.hasRGB, true);

  const lidarParsed = parseGLBMesh(makeTestGLB({hasRGB: false}));
  assert.equal(lidarParsed.meta.hasRGB, false);

  const parent = new T.Group();
  const layer = createMeshLayer(parent);
  assert.equal(layer.setFromGLB(rgbParsed, [1, 2, 3], 0.5), true);
  assert.equal(layer.hasModel, true);
  assert.equal(layer.hasRGB, true);
  assert.equal(layer.preset, 'real');

  assert.equal(layer.setFromGLB(lidarParsed, [1, 2, 3], 0.5), true);
  assert.equal(layer.hasRGB, false);
  assert.equal(layer.preset, 'elevation');

  const fieldUrl = new URL('../maps/field-20261127.glb', import.meta.url);
  if (existsSync(fieldUrl)) {
    const raw = readFileSync(fieldUrl);
    const glb = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const parsedField = parseGLBMesh(glb);
    assert.ok(parsedField.triangleCount > 20000);
  }
});

test('浏览器端实时表面网格化可将任意本地 PCD 转为连续三角网格', () => {
  const raw = readFileSync(new URL('../maps/field-20261127.pcd', import.meta.url));
  const pcdBuf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const cloud = parsePCD(pcdBuf);

  const built = buildSurfaceMeshFromCloud(cloud);
  assert.ok(built);
  assert.ok(built.vertexCount > 500);
  assert.ok(built.triangleCount > 500);

  const parent = new T.Group();
  const layer = createMeshLayer(parent);
  assert.equal(layer.setFromCloud(cloud, 0.05), true);
  assert.equal(layer.hasModel, true);
  layer.setSliceMax(0.5);
  layer.setVisible(true);
  assert.equal(parent.children[0].visible, true);
});
