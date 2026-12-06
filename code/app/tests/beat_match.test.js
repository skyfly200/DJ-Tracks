// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const BM = require('../beat_match.js');

const grid = (bpm, first = 0, n = 200) => Array.from({ length: n }, (_, i) => first + (i * 60) / bpm);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, a + ' != ' + b);

test('beatPhase is the position inside the beat', () => {
  const g = grid(120);           // a beat every 0.5 s
  near(BM.beatPhase(g, 0), 0);
  near(BM.beatPhase(g, 0.25), 0.5);
  near(BM.beatPhase(g, 3.1), 0.2);
  near(BM.beatPhase(g, -0.1), 0.8);   // before the first beat extrapolates
  assert.strictEqual(BM.beatPhase([1], 3), null);
});

test('wrapPhase picks the shortest way round', () => {
  near(BM.wrapPhase(0.9), -0.1);
  near(BM.wrapPhase(-0.9), 0.1);
  near(BM.wrapPhase(0.5), -0.5);
  near(BM.wrapPhase(0.2), 0.2);
});

test('phaseError: equal phase gives zero, ahead is positive, behind is negative', () => {
  const m = grid(120), d = grid(128, 0.1);
  near(BM.phaseError(m, 10, m, 10), 0);
  near(BM.phaseError(m, 10, m, 10.05), 0.1);    // deck 50 ms ahead of a 500 ms beat
  near(BM.phaseError(m, 10, m, 9.95), -0.1);
  near(BM.phaseError(m, 10, m, 10.5), 0);       // a whole beat out is in phase
  near(BM.phaseError(m, 10, m, 10.4), -0.2);    // 0.4 s ahead is 0.2 beats behind the next beat
  assert.strictEqual(BM.phaseError(m, 10, [], 3), null);
  assert.ok(Math.abs(BM.phaseError(m, 10, d, 5)) <= 0.5);
});

test('tempoRate matches the played BPM', () => {
  near(BM.tempoRate(126, 120), 1.05);
  near(BM.tempoRate(120, 128), 0.9375);
  assert.strictEqual(BM.tempoRate(0, 120), null);
  assert.strictEqual(BM.tempoRate(120, null), null);
});

test('correctionFactor pushes against the error, is capped, and has a dead zone', () => {
  const spb = 0.5;
  assert.ok(BM.correctionFactor(0.1, spb) < 1, 'deck ahead slows down');
  assert.ok(BM.correctionFactor(-0.1, spb) > 1, 'deck behind speeds up');
  near(BM.correctionFactor(0.5, spb), 0.96);
  near(BM.correctionFactor(-0.5, spb), 1.04);
  near(BM.correctionFactor(0.004, spb), 1);       // 2 ms: leave it
  assert.strictEqual(BM.correctionFactor(null, spb), 1);
});

test('jumpSeconds lands the deck on the master beat', () => {
  const m = grid(120), d = grid(120, 0.13);
  const t = 7.31, e = BM.phaseError(m, 10.2, d, t);
  const t2 = t + BM.jumpSeconds(e, 0.5);
  near(BM.phaseError(m, 10.2, d, t2), 0, 1e-9);
});

test('following the correction converges to lock at a matched tempo', () => {
  const m = grid(124), d = grid(124, 0.21);
  let tm = 20, td = 3.37;
  const dt = 0.06;
  for (let i = 0; i < 2000; i++) {   // two minutes of 60 ms ticks
    const e = BM.phaseError(m, tm, d, td);
    tm += dt; td += dt * BM.correctionFactor(e, 60 / 124);
  }
  assert.ok(Math.abs(BM.phaseError(m, tm, d, td) * 60 / 124) < 0.005, 'within 5 ms');
});

test('syncState reports off, wait, tempo, syncing and locked', () => {
  assert.strictEqual(BM.syncState({ enabled: false }).state, 'off');
  assert.strictEqual(BM.syncState({ enabled: true, hasSource: false }).state, 'wait');
  assert.strictEqual(BM.syncState({ enabled: true, hasSource: true, errBeats: null }).state, 'tempo');
  const s = BM.syncState({ enabled: true, hasSource: true, errBeats: 0.01, secPerBeat: 0.5 });
  assert.strictEqual(s.state, 'locked'); near(s.ms, 5);
  assert.strictEqual(BM.syncState({ enabled: true, hasSource: true, errBeats: -0.2, secPerBeat: 0.5 }).state, 'syncing');
});

test('snapToGrid snaps to the nearest beat step and is off at q=0', () => {
  const g = grid(120);   // beat every 0.5 s
  near(BM.snapToGrid(g, 1.2, 1), 1.0);
  near(BM.snapToGrid(g, 1.3, 1), 1.5);
  near(BM.snapToGrid(g, 1.2, 4), 2.0);     // bar = 4 beats
  near(BM.snapToGrid(g, 0.9, 0.5), 1.0);   // half-beat step
  near(BM.snapToGrid(g, 1.2, 0), 1.2);     // quantize off
  near(BM.snapToGrid([], 1.2, 1), 1.2);    // no grid
  near(BM.snapToGrid(g, 0.1, 4), 0);       // never negative
  near(BM.snapToGrid(grid(120, 0.1), 0.05, 1), 0.1);
});
