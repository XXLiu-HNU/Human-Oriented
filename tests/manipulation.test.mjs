import test from 'node:test';
import assert from 'node:assert/strict';
import {Group, Vector3} from 'three';
import {TableGesture, readInput, isHandInput, MIN_SCALE} from '../viewer/manipulation.mjs';

const at = (x, y=0, z=0) => new Vector3(x,y,z);
const close = (v, n) => assert.ok(Math.abs(v-n) < 1e-6, `${v} ≠ ${n}`);
test('单手拖动、第二只手接入与松开、追踪恢复均不跳变', () => {
  const table = new Group(), gesture = new TableGesture(table);
  gesture.update(at(1), null);
  gesture.update(at(1.2), null);
  close(table.position.x, .2);
  gesture.update(at(1.2), at(1.6));
  close(table.scale.x, 1);
  gesture.update(at(1), at(1.8));
  close(table.scale.x, 2);
  close(table.position.x, .2);
  gesture.update(null, at(1.8));
  gesture.update(null, at(1.9));
  close(table.position.x, .3);
  gesture.update(null, null);
  gesture.update(null, at(-2));
  close(table.position.x, .3);
});

test('双手旋转保持水平，缩放有限，过近的起始点安全', () => {
  const table = new Group(), gesture = new TableGesture(table);
  gesture.update(at(-.1), at(.1));
  gesture.update(at(0,0,1), at(0,0,-1));
  close(table.rotation.y, Math.PI / 2);
  close(table.scale.x, 10);
  gesture.update(at(0,0,2.5), at(0,0,-2.5));
  close(table.scale.x, 20);
  gesture.update(at(0), at(.001));
  close(table.scale.x, MIN_SCALE);
  gesture.update(null,null);
  gesture.update(at(0), at(0));
  gesture.update(at(0), at(.3));
  assert.ok(Number.isFinite(table.scale.x));
});

test('捏合采用两个距离阈值；追踪丢失时清除输入', () => {
  let gap = .015;
  const source = {hand:new Map([['thumb-tip','t'],['index-finger-tip','i']])};
  const frame = {getJointPose: k => gap === null ? null : {transform:{position:at(k==='t' ? 0 : gap)}}};
  const state = {position:at(0), pressed:false};
  assert.ok(readInput(source, frame, {}, state));
  close(state.position.x, .0075);
  assert.ok(state.pressed);
  gap = .028;
  readInput(source, frame, {}, state);
  assert.ok(state.pressed);
  assert.equal(state.pinchProgress, 1);
  gap = .05;
  readInput(source, frame, {}, state);
  assert.equal(state.pressed,false);
  assert.ok(state.pinchProgress > 0 && state.pinchProgress < 1);
  gap = null;
  assert.equal(readInput(source, frame, {}, state), false);
  assert.equal(state.pressed,false);
  assert.equal(state.pinchProgress, 0);
});

test('手势 select 不会被判断为手柄扳机，手柄侧握可拖动', () => {
  assert.ok(isHandInput({profiles:['generic-hand-select']}));
  const controller = {profiles:['pico-4-ultra'], gripSpace:{}, gamepad:{mapping:'xr-standard',buttons:[{}, {pressed:true}]}};
  assert.equal(isHandInput(controller), false);
  const state = {position:at(0)};
  assert.ok(readInput(controller,{getPose: () => ({transform:{position:at(.3)}})}, {},state));
  assert.ok(state.pressed);
  close(state.position.x,.3);
});

test('放低在腰腹部的手与推测关节不会误触发捏合，胸前开始的捏合允许轻微下移', () => {
  const eye = at(0, 1.6, 0);
  let y = 1.05, emulated = false;
  const source = {hand: new Map([['thumb-tip', 't'], ['index-finger-tip', 'i']])};
  const frame = {
    getJointPose: k => ({
      emulatedPosition: emulated,
      transform: {position: at(k === 't' ? 0 : 0.01, y, -0.35)}
    })
  };
  const state = {position: at(0), pressed: false};
  // Resting hand 55cm below eye level must not start a pinch even with fingers touching
  assert.ok(readInput(source, frame, {}, state, false, eye));
  assert.equal(state.pressed, false);

  // Emulated pose at chest level must not trigger a pinch
  y = 1.3;
  emulated = true;
  assert.equal(readInput(source, frame, {}, state, false, eye), false);
  assert.equal(state.pressed, false);

  // Valid chest-level pinch succeeds, and stays active when dragged slightly down (hysteresis)
  emulated = false;
  assert.ok(readInput(source, frame, {}, state, false, eye));
  assert.equal(state.pressed, true);
  y = 1.05;
  assert.ok(readInput(source, frame, {}, state, false, eye));
  assert.equal(state.pressed, true);

  // Dropping all the way down releases the pinch
  y = 0.9;
  assert.ok(readInput(source, frame, {}, state, false, eye));
  assert.equal(state.pressed, false);
});
