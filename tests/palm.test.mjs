import test from 'node:test';
import assert from 'node:assert/strict';
import {Group, Vector3} from 'three';
import * as palm from '../viewer/palm.mjs';

const eye = new Vector3(0, 1.6, 0);
const fingers = ['index', 'middle', 'ring', 'pinky'];
function openHand(side) {
  // Both hands point away from the wearer (-Z). With palms up, the thumbs point outwards.
  const sign = side === 'right' ? 1 : -1;
  const hand = new Map();
  const joint = (name, x, z) => hand.set(name, new Vector3(x * sign, 1.3, z));
  joint('wrist', 0, -.2);
  joint('index-finger-phalanx-proximal', .032, -.28);
  joint('pinky-finger-phalanx-proximal', -.032, -.28);
  joint('thumb-tip', .065, -.286);
  for (let i = 0; i < fingers.length; i++)
    joint(fingers[i] + '-finger-tip', .032 - i * .021, [-.35, -.357, -.345, -.329][i]);
  return {handedness: side, hand};
}
const frame = {getJointPose: position => ({transform: {position}})};
const read = source => palm.readPalmPose(source, frame, {}, eye);

test('左右手掌朝上并伸展手指时取得掌心，翻面和放低可解除锁定', () => {
  for (const side of ['left', 'right']) {
    const source = openHand(side);
    const center = read(source);
    assert.ok(center.isVector3 && Math.abs(center.x) < .01);
    assert.ok(center.z < -.22 && center.z > -.27);
    for (const p of source.hand.values()) p.x *= -1;
    assert.equal(read(source), false);
    for (const p of source.hand.values()) { p.x *= -1; p.y -= .4; }
    assert.equal(read(source), false);
  }
});

test('蜷指、捏合、缺失关节和失去头部追踪都不能召回或解除锁定', () => {
  const source = openHand('right');
  source.hand.get('ring-finger-tip').z = -.255;
  assert.equal(read(source), null);
  source.hand.get('ring-finger-tip').z = -.351;
  source.hand.get('thumb-tip').copy(source.hand.get('index-finger-tip'));
  assert.equal(read(source), null);
  source.hand.delete('wrist');
  assert.equal(read(source), null);
  assert.equal(palm.readPalmPose(openHand('left'), frame, {}, null), null);
});

const handA = {handedness: 'right'};
const handB = {handedness: 'left'};
const handPos = new Vector3(.18, 1.28, -.35);
const candidate = (source = handA, position = handPos) => ({source, position});
function hold(recall, start, end, candidates, blocked = false) {
  const summons = [];
  for (let t = start; t <= end; t += 20) {
    if (recall.update(t, candidates, blocked, .105)) summons.push(t);
  }
  return summons;
}

test('抬稳约 600 毫秒才召回，平滑缩小悬停在掌心上方并跟随', () => {
  const table = new Group();
  table.position.set(0, 1.1, -.9);
  table.rotation.y = .85;
  const recall = new palm.PalmRecall(table);
  assert.deepEqual(hold(recall, 0, 300, [candidate()]), []);
  assert.ok(recall.progress > .4 && recall.progress < .6);
  assert.equal(table.scale.x, 1);
  assert.deepEqual(hold(recall, 320, 600, [candidate()]), [600]);
  assert.equal(recall.carrying, true);
  hold(recall, 620, 640, [candidate()]);
  assert.ok(table.scale.x < 1 && table.scale.x > .25);
  const moved = handPos.clone().add(new Vector3(.13, .04, .05));
  assert.deepEqual(hold(recall, 660, 2000, [candidate(handA, moved)]), []);
  assert.ok(table.scale.x * .6 >= .12 && table.scale.x * .6 <= .15);
  assert.ok(Math.abs(table.position.x - moved.x) < .001 && Math.abs(table.position.z - moved.z) < .001);
  const clearance = table.position.y - .105 * table.scale.x - moved.y;
  assert.ok(clearance >= .02 && clearance <= .03);
  assert.equal(table.rotation.y, .85);
});

test('拿走或追踪中断后固定沙盘，同侧保持举掌或更换输入源均不会重召', () => {
  for (const interrupted of ['grab', 'lost', 'reset']) {
    const table = new Group(), recall = new palm.PalmRecall(table);
    hold(recall, 0, 1100, [candidate()]);
    if (interrupted === 'grab') recall.update(1120, [candidate(), candidate(handB, null)], true, .105);
    if (interrupted === 'lost') recall.update(1120, [], false, .105);
    if (interrupted === 'reset') recall.reset();
    assert.equal(recall.carrying, false);
    const released = table.position.clone(), scale = table.scale.x;
    const replacement = {handedness: 'right'};
    const raised = candidate(replacement, new Vector3(-.15, 1.3, -.4));
    assert.deepEqual(hold(recall, 1140, 2000, [raised]), []);
    assert.equal(table.scale.x, scale);
    assert.deepEqual(table.position, released);
    hold(recall, 2020, 2140, [candidate(replacement, false)]);
    assert.deepEqual(hold(recall, 2160, 2780, [raised]), [2760]);
  }
});

test('掌心快速放低后停止跟随', () => {
  const table = new Group(), recall = new palm.PalmRecall(table);
  hold(recall, 0, 1000, [candidate()]);
  const released = table.position.clone();
  const lowered = handPos.clone(); lowered.y -= .18;
  recall.update(1020, [candidate(handA, lowered)], false, .105);
  assert.equal(recall.carrying, false);
  assert.deepEqual(table.position, released);
});

test('大幅移动、换手和帧中断都不能延续之前的举掌计时', () => {
  const table = new Group(), recall = new palm.PalmRecall(table);
  hold(recall, 0, 400, [candidate()]);
  const moved = handPos.clone(); moved.x += .2;
  assert.deepEqual(hold(recall, 420, 800, [candidate(handA, moved)]), []);
  assert.deepEqual(hold(recall, 820, 1200, [candidate(handB)]), []);
  assert.equal(recall.update(1900, [candidate(handB)], false, .105), false);
  assert.equal(table.scale.x, 1);
});

test('举掌计时遇到短暂的关节缺失后，从下一次稳定张掌重新计时', () => {
  const recall = new palm.PalmRecall(new Group());
  hold(recall, 0, 240, [candidate()]);
  recall.update(260, [candidate(handA, null)], false, .105);
  assert.deepEqual(hold(recall, 280, 900, [candidate()]), [880]);
});

test('缓慢下放穿过胸前高度边界时继续跟随，真正放低才标记放置', () => {
  const source = openHand('left');
  for (const joint of source.hand.values()) joint.y = eye.y - .48;
  assert.equal(read(source), null);
  assert.ok(palm.readPalmPose(source, frame, {}, eye, new Vector3(), true));
  const recall = new palm.PalmRecall(new Group());
  hold(recall, 0, 1000, [candidate()]);
  recall.update(1020, [{source: handA, position: false, center: handPos.clone().setY(handPos.y - .13)}], false, .1);
  assert.equal(recall.placed, true);
  recall.update(1040, [], false, .1);
  assert.equal(recall.placed, false);
});
