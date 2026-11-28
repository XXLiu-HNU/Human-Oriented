import test from 'node:test';
import assert from 'node:assert/strict';
import {createLessonProgress} from '../viewer/lesson.mjs';

function practice() {
  const lesson = createLessonProgress();
  lesson.start();
  let time = 0;
  const pos = (x, y = 1, z = 0) => ({x, y, z});
  function frame(extra = {}, dt = 100) {
    lesson.update({time: time += dt, grabCount: 0, scale: 1, position: pos(0), ...extra});
  }
  function hold(n, fields = {}, dt = 100) { for (let i = 0; i < n; i++) frame(fields, dt); }
  return {lesson, frame, hold, pos};
}

test('自然顺序引导：单手移动 -> 双手缩放 -> 食指探点 -> 掌心召回，无 6 秒硬等', () => {
  const {lesson, frame, hold, pos} = practice();
  assert.equal(lesson.step, 'drag');

  // Step 1: pinch, move >= 6cm, release -> instant pass (~850ms transition)
  frame();
  frame({grabCount: 1, grabHand: 'left', position: pos(0)});
  assert.equal(lesson.cue, 'move');
  frame({grabCount: 1, grabHand: 'left', position: pos(0.08)});
  assert.equal(lesson.cue, 'release');
  frame({grabCount: 0, released: true});
  assert.equal(lesson.cue, 'pass');
  hold(9);
  assert.equal(lesson.step, 'scale');

  // Step 2: two-hand scale (either expand or shrink works immediately)
  frame();
  frame({grabCount: 2, scale: 1.0});
  frame({grabCount: 2, scale: 1.22});
  assert.equal(lesson.cue, 'pass');
  hold(9);
  assert.equal(lesson.step, 'probe');

  // Step 3: index finger enters point cloud for ~320ms
  frame();
  hold(4, {probeInside: true});
  assert.equal(lesson.cue, 'pass');
  hold(9);
  assert.equal(lesson.step, 'summon');

  // Step 4: palm recall -> lower to place -> complete
  frame();
  frame({summoned: true, palm: pos(0)});
  assert.equal(lesson.cue, 'lower');
  frame({placed: true});
  assert.equal(lesson.step, 'complete');
  hold(23);
  assert.equal(lesson.active, false);
});

test('双向缩放皆可通过，未达阈值或中途松手不误判', () => {
  const {lesson, frame, hold, pos} = practice();
  // Finish step 1
  frame();
  frame({grabCount: 1, grabHand: 'right', position: pos(0)});
  frame({grabCount: 1, grabHand: 'right', position: pos(0.03)});
  frame({grabCount: 0, released: true});
  assert.equal(lesson.step, 'drag'); // 3cm is too short

  frame({grabCount: 1, grabHand: 'right', position: pos(0)});
  frame({grabCount: 1, grabHand: 'right', position: pos(0.07)});
  frame({grabCount: 0, released: true});
  hold(9);
  assert.equal(lesson.step, 'scale');

  // Shrinking by >= 18% ratio also passes cleanly
  frame();
  frame({grabCount: 2, scale: 1.5});
  frame({grabCount: 2, scale: 1.2});
  assert.equal(lesson.cue, 'pass');
});

test('退出练习后停止推进，重新开始回到第一步单手移动', () => {
  const {lesson, frame, pos} = practice();
  lesson.stop();
  frame({grabCount: 1, grabHand: 'left', position: pos(0.1)});
  assert.equal(lesson.active, false);
  lesson.start();
  assert.equal(lesson.step, 'drag');
  assert.equal(lesson.cue, 'drag');
});
