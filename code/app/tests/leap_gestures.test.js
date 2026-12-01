// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const { createRecognizer } = require('../leap_gestures.js');

const DOWN = [0, -1, 0];
function hand(type, o) {
  return Object.assign({ id: type === 'left' ? 1 : 2, type, palmPosition: [type === 'left' ? -100 : 100, 200, 0],
    palmVelocity: [0, 0, 0], palmNormal: DOWN, grabStrength: 0, pinchStrength: 0 }, o);
}
function run(frames) {
  const r = createRecognizer();
  return frames.flatMap((hands, i) => r.update({ timestamp: i * 16000, hands }));
}
const of = (evs, gesture) => evs.filter(e => e.gesture === gesture);
const sum = evs => evs.reduce((a, e) => a + e.delta, 0);

test('pinch and lift moves up by the travel distance', () => {
  const frames = [];
  for (let y = 200; y <= 310; y += 10) frames.push([hand('right', { pinchStrength: 1, palmPosition: [100, y, 0] })]);
  const ev = of(run(frames), 'pinchVertical');
  assert.ok(ev.length > 0);
  assert.ok(Math.abs(sum(ev) - 110 / 220) < 1e-9, 'full travel counted including axis lock');
  assert.strictEqual(of(run(frames), 'pinchHorizontal').length, 0);
});

test('pinch locks to the horizontal axis', () => {
  const frames = [];
  for (let x = 100; x >= 0; x -= 10) frames.push([hand('left', { pinchStrength: 1, palmPosition: [x, 200 + (x % 20 ? 2 : 0), 0] })]);
  const evs = run(frames);
  assert.ok(sum(of(evs, 'pinchHorizontal')) < 0);
  assert.strictEqual(of(evs, 'pinchVertical').length, 0);
});

test('quick fist is a tap, held still', () => {
  const frames = [[hand('right')], [hand('right', { grabStrength: 1, pinchStrength: 1 })], [hand('right', { grabStrength: 1, pinchStrength: 1 })], [hand('right')]];
  const evs = run(frames);
  assert.strictEqual(of(evs, 'grabTap').length, 1);
  assert.strictEqual(of(evs, 'pinchVertical').length, 0);
});

test('long fist is not a tap', () => {
  const frames = [[hand('right', { grabStrength: 1 })]];
  for (let i = 0; i < 60; i++) frames.push([hand('right', { grabStrength: 1 })]);   // ~1 s
  frames.push([hand('right')]);
  assert.strictEqual(of(run(frames), 'grabTap').length, 0);
});

test('fist and twist turns a knob, not a tap', () => {
  const frames = [];
  for (let deg = 0; deg <= 60; deg += 5) {
    const a = deg * Math.PI / 180;
    frames.push([hand('right', { grabStrength: 1, palmNormal: [-Math.sin(a), -Math.cos(a), 0] })]);
  }
  frames.push([hand('right')]);
  const evs = run(frames);
  const tw = of(evs, 'grabTwist');
  assert.ok(tw.length > 0);
  assert.ok(sum(tw) > 0, 'clockwise is positive');
  assert.ok(Math.abs(sum(tw) - 60 / 150) < 1e-6);
  assert.strictEqual(of(evs, 'grabTap').length, 0);
});

test('swipe fires once per flick, with cooldown', () => {
  const fast = hand('left', { palmVelocity: [-1500, 100, 0] });
  const evs = run([[hand('left')], [fast], [fast], [fast]]);
  assert.strictEqual(of(evs, 'swipeLeft').length, 1);
});

test('slow or diagonal movement is not a swipe', () => {
  const evs = run([[hand('left', { palmVelocity: [-600, 0, 0] })], [hand('left', { palmVelocity: [-1300, 1200, 0] })]]);
  assert.strictEqual(evs.filter(e => e.kind === 'trigger').length, 0);
});

test('both hands pinching drives one shared control and not the per-hand ones', () => {
  const frames = [];
  for (let dx = 0; dx <= 90; dx += 10) frames.push([
    hand('left', { pinchStrength: 1, palmPosition: [-100 + dx, 200, 0] }),
    hand('right', { pinchStrength: 1, palmPosition: [100 + dx, 230 + dx, 0] })]);
  const evs = run(frames);
  assert.ok(Math.abs(sum(of(evs, 'twoHandPinch')) - 90 / 300) < 1e-9);
  assert.strictEqual(of(evs, 'pinchVertical').length + of(evs, 'pinchHorizontal').length, 0);
});

test('a hand leaving resets its state', () => {
  const evs = run([[hand('right', { grabStrength: 1 })], [], [hand('right')]]);
  assert.ok(evs.some(e => e.kind === 'state' && e.mode === 'gone'));
  assert.strictEqual(of(evs, 'grabTap').length, 0, 'losing the hand mid-fist is not a tap');
});

test('releasing a pinch quickly does not count as a swipe', () => {
  const evs = run([[hand('right', { pinchStrength: 1 })], [hand('right', { palmVelocity: [1500, 0, 0] })]]);
  assert.strictEqual(of(evs, 'swipeRight').length, 0);
});
