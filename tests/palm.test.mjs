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

function fistHand(side) {
  const source = openHand(side);
  const sign = side === 'right' ? 1 : -1;
  // Curl all four fingertips tightly back into the palm near/behind the proximal knuckles.
  for (let i = 0; i < fingers.length; i++) {
    source.hand.set(fingers[i] + '-finger-tip', new Vector3((.026 - i * .017) * sign, 1.292, -.255));
  }
  source.hand.set('thumb-tip', new Vector3(.034 * sign, 1.305, -.265));
  return source;
}

test('握拳识别区分张掌、单指弯曲、捏合与放低手腕', () => {
  for (const side of ['left', 'right']) {
    assert.equal(palm.readFistPose(openHand(side), frame, {}, eye), null);
    const fist = fistHand(side);
    const center = palm.readFistPose(fist, frame, {}, eye);
    assert.ok(center?.isVector3 && Math.abs(center.x) < .01);
    // Extending one finger breaks the fist
    fist.hand.get('index-finger-tip').z = -.35;
    assert.equal(palm.readFistPose(fist, frame, {}, eye), null);
    // Lowering below waist/chest threshold ignores resting fists
    const lowFist = fistHand(side);
    for (const p of lowFist.hand.values()) p.y = eye.y - .60;
    assert.equal(palm.readFistPose(lowFist, frame, {}, eye), null);
  }
});

test('掌心托举时握拳将沙盘坍缩收起，未托举时握拳不会误收起；收起后握拳转张开重新展开托举', () => {
  const table = new Group();
  table.position.set(0, 1.1, -.85);
  table.rotation.y = .42;
  const recall = new palm.PalmRecall(table);
  const fistPos = handPos.clone();

  // Making a fist while NOT carrying must never stow the floating map
  recall.update(0, [{source: handA, position: null, fist: fistPos}], false, .105);
  recall.update(80, [{source: handA, position: null, fist: fistPos}], false, .105);
  assert.equal(recall.stowed, false);
  assert.equal(table.visible, true);

  // Summon onto palm (600 ms dwell + settle to mini palm scale)
  assert.deepEqual(hold(recall, 100, 1100, [candidate()]), [700]);
  assert.equal(recall.carrying, true);
  assert.ok(table.scale.x < .3);

  // Realistic transition: 2 frames of half-curled fingers (position: null, fist: null) -> fist
  recall.update(1120, [{source: handA, position: null, fist: null}], false, .105);
  recall.update(1140, [{source: handA, position: null, fist: null}], false, .105);
  recall.update(1160, [{source: handA, position: null, fist: fistPos}], false, .105);
  assert.equal(recall.stowed, false); // Waiting brief confirmation
  recall.update(1200, [{source: handA, position: null, fist: fistPos}], false, .105);
  assert.equal(recall.stowed, true);
  assert.equal(recall.justStowed, true);
  assert.equal(recall.carrying, false);

  // During collapse animation table shrinks, then hides completely after 260 ms
  recall.update(1320, [{source: handA, position: null, fist: fistPos}], false, .105);
  assert.equal(table.visible, true);
  assert.ok(table.scale.x < .15);
  recall.update(1480, [{source: handA, position: null, fist: null}], false, .105);
  assert.equal(table.visible, false);

  // Merely raising an open palm without first making a fist stays stowed
  hold(recall, 1520, 2180, [candidate(handB)]);
  assert.equal(recall.stowed, true);
  assert.equal(table.visible, false);

  // Fist -> intermediate uncurl -> open palm unstows and blooms onto palm in carrying mode
  recall.update(2220, [{source: handB, position: null, fist: fistPos}], false, .105);
  assert.equal(recall.fistArmed, true);
  recall.update(2260, [{source: handB, position: null, fist: null}], false, .105);
  const reopened = recall.update(2300, [candidate(handB, handPos)], false, .105);
  assert.equal(reopened, true);
  assert.equal(recall.justUnstowed, true);
  assert.equal(recall.stowed, false);
  assert.equal(recall.carrying, true);
  assert.equal(table.visible, true);
  assert.ok(Math.abs(table.rotation.y - .42) < 1e-6);

  // Smoothly grows back to mini carrying scale above the palm
  hold(recall, 2320, 3000, [candidate(handB, handPos)]);
  assert.ok(Math.abs(table.scale.x - .225) < .01);
});

test('手背朝上握拳及指尖被遮挡推测(emulatedPosition)时均可稳定识别，翻掌过程不会中断蓄能与收放', () => {
  const fist = fistHand('right');
  // Flip hand palm-down (back-of-hand up, avoiding PICO's palm-up system menu gesture)
  for (const p of fist.hand.values()) p.x *= -1;
  // Real WebXR joints return DOMPointReadOnly ({x, y, z, w} without Vector3 methods)
  const occludedFrame = {
    getJointPose: position => ({
      transform: {position: {x: position.x, y: position.y, z: position.z, w: 1}},
      emulatedPosition: true
    })
  };
  const fistPos = palm.readFistPose(fist, occludedFrame, {}, eye);
  assert.ok(fistPos?.isVector3);

  // If tracking is truly lost (getJointPose returns null), returns null
  const lostFrame = {getJointPose: () => null};
  assert.equal(palm.readFistPose(fist, lostFrame, {}, eye), null);

  // Carrying -> wrist flips palm-down (position: false at chest height) into fist -> stows cleanly!
  const table = new Group();
  const recall = new palm.PalmRecall(table);
  hold(recall, 0, 1000, [candidate()]);
  assert.equal(recall.carrying, true);
  recall.update(1020, [{source: handA, position: false, center: handPos, fist: null}], false, .1);
  recall.update(1050, [{source: handA, position: false, center: handPos, fist: fistPos}], false, .1);
  recall.update(1090, [{source: handA, position: false, center: handPos, fist: fistPos}], false, .1);
  assert.equal(recall.stowed, true);

  // Wait past collapse, release fist, then hold palm-down fist -> flip wrist (position: false) -> open palm!
  recall.update(1500, [{source: handA, position: false, center: handPos, fist: null}], false, .1);
  recall.update(1560, [{source: handA, position: false, center: handPos, fist: fistPos}], false, .1);
  assert.equal(recall.fistArmed, true);
  // Mid-flip frames where palm is still rotating upward (position: false, fist: null) must NOT cancel arming!
  recall.update(1680, [{source: handA, position: false, center: handPos, fist: null}], false, .1);
  assert.equal(recall.fistArmed, true);
  const bloomed = recall.update(1820, [candidate(handA, handPos)], false, .1);
  assert.equal(bloomed, true);
  assert.equal(recall.stowed, false);
  assert.equal(recall.carrying, true);
  assert.equal(table.visible, true);
});
