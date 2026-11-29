import test from 'node:test';
import assert from 'node:assert/strict';
import {DOCK_BUTTONS, DOCK_LAYOUT, hitTestDockLocal, isInDockGuardZone, computeFixedDockTransform} from '../viewer/xr-ui.mjs';

test('悬浮工具栏按钮命中检测覆盖所有按钮并过滤越界点', () => {
  const count = DOCK_BUTTONS.length;
  const usable = DOCK_LAYOUT.width - DOCK_LAYOUT.padX * 2;
  const step = (usable + DOCK_LAYOUT.gap) / count;
  const btnWidth = step - DOCK_LAYOUT.gap;

  for (let i = 0; i < count; i++) {
    const cx = -usable * 0.5 + i * step + btnWidth * 0.5;
    assert.equal(hitTestDockLocal({x: cx, y: 0, z: 0}), i);
    assert.equal(hitTestDockLocal({x: cx, y: 0.02, z: 0.03}), i);
  }

  assert.equal(hitTestDockLocal({x: 0, y: 0, z: 0.1}), -1);
  assert.equal(hitTestDockLocal({x: 0, y: 0.12, z: 0}), -1);
  assert.equal(hitTestDockLocal({x: 0.5, y: 0, z: 0}), -1);
  assert.equal(hitTestDockLocal({x: -0.5, y: 0, z: 0}), -1);

  // Guard zone covers button margins and status bar, rejecting distant hands
  assert.equal(isInDockGuardZone({x: 0, y: 0.06, z: 0.09}), true);
  assert.equal(isInDockGuardZone({x: 0.25, y: 0, z: 0}), true);
  assert.equal(isInDockGuardZone({x: 0, y: 0, z: 0.2}), false);
  assert.equal(isInDockGuardZone({x: 0, y: 0.25, z: 0}), false);
});

test('悬浮工具栏固定在观察者正前下方，不受沙盘缩放影响', () => {
  const viewerPos = {x: 0.2, y: 1.5, z: 0.1};
  const front = computeFixedDockTransform(viewerPos, {x: 0, y: -0.2, z: -1});
  assert.ok(Math.abs(front.position.x - 0.2) < 1e-6);
  assert.ok(front.position.z < viewerPos.z);
  assert.ok(front.position.y < viewerPos.y);
  assert.ok(Math.abs(front.yaw) < 1e-6);

  // Facing +X should place dock along +X and yaw facing back toward viewer (-X)
  const right = computeFixedDockTransform(viewerPos, {x: 1, y: 0, z: 0});
  assert.ok(right.position.x > viewerPos.x);
  assert.ok(Math.abs(right.yaw + Math.PI / 2) < 1e-6);
});

test('沉浸回放按钮支持手指和手柄，停止后仍可从头播放', async t => {
  const {createXRDock} = await import('../viewer/xr-ui.mjs');
  const {Vector3} = await import('three');
  const doc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {configurable: true,
    value: {createElement: () => ({getContext: () => ({})})}});
  t.after(() => doc ? Object.defineProperty(globalThis, 'document', doc) : delete globalThis.document);
  const actions = [];
  const dock = createXRDock(id => actions.push(id));
  dock.group.visible = true;
  const left = new Vector3(-.05, -.082, 0);
  const right = new Vector3(.05, -.082, .2);
  const towardsDock = new Vector3(0, 0, -1);
  assert.equal(dock.probeWorldPoint(left).index, -1);
  dock.setState({replayAvailable: true, playingRecording: true});
  const poke = dock.probeWorldPoint(left);
  assert.ok(poke.poking && poke.inGuard);
  assert.ok(dock.trigger(poke.index, 1000));
  const hit = dock.hitTestWorldRay(right, towardsDock);
  assert.ok(dock.trigger(hit.index, 1500));
  dock.setState({playingRecording: false});
  assert.equal(dock.trigger(hit.index, 2000), false);
  assert.ok(dock.trigger(poke.index, 2500));
  assert.deepEqual(actions, ['replay', 'stopReplay', 'replay']);
  dock.setState({replayAvailable: false});
  assert.equal(dock.hitTestWorldRay(right, towardsDock).index, -1);
});
