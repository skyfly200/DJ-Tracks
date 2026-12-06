// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const TM = require('../track_match.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, a + ' != ' + b);
const T = (file, bpm, camelot, loudness, tonal) => ({ file, bpm, camelot, loudness, tonal });
const flat = { sub: 5, bass: 30, low_mid: 15, mid: 25, upper_mid: 15, air: 10 };

test('keyScore follows the Camelot wheel', () => {
  near(TM.keyScore('8A', '8A'), 1);
  near(TM.keyScore('8A', '8B'), 0.9);     // relative major
  near(TM.keyScore('8A', '9A'), 0.85);
  near(TM.keyScore('8A', '7A'), 0.85);
  near(TM.keyScore('12A', '1A'), 0.85);   // wraps round the wheel
  near(TM.keyScore('8A', '10A'), 0.5);
  assert.ok(TM.keyScore('8A', '2A') < 0.1);
  assert.strictEqual(TM.keyScore('8A', null), null);
  assert.strictEqual(TM.keyScore('x', '8A'), null);
});

test('bpmScore folds half and double time', () => {
  near(TM.bpmScore(128, 128).score, 1);
  assert.ok(TM.bpmScore(128, 126).score > 0.8);
  assert.strictEqual(TM.bpmScore(128, 64).fold, 2);
  near(TM.bpmScore(128, 64).score, 0.85);       // exact half time, small penalty
  near(TM.bpmScore(70, 140).score, 0.85);
  assert.strictEqual(TM.bpmScore(128, 100).score, 0);
  assert.strictEqual(TM.bpmScore(0, 100), null);
});

test('energyOf maps loudness to 0..1 and energyScore rewards a fit', () => {
  assert.strictEqual(TM.energyOf({ loudness: -50 }), 0);
  assert.strictEqual(TM.energyOf({ loudness: -5 }), 1);
  assert.strictEqual(TM.energyOf({}), null);
  near(TM.energyScore(0.6, 0.6), 1);
  near(TM.energyScore(0.1, 0.6), 0);
});

test('tonalScore is 1 for the same shape and lower for a different one', () => {
  near(TM.tonalScore(flat, flat), 1);
  const bright = { sub: 0, bass: 5, low_mid: 10, mid: 25, upper_mid: 35, air: 25 };
  assert.ok(TM.tonalScore(flat, bright) < 0.7);
  assert.strictEqual(TM.tonalScore(null, flat), null);
});

test('score blends the parts by weight and drops missing parts', () => {
  const ref = T('r', 128, '8A', -20, flat);
  const same = T('s', 128, '8A', -20, flat);
  const r = TM.score(ref, same, { lift: 0 });
  near(r.score, 1);
  // a candidate with no key or tonal data ranks on tempo and energy alone
  const bare = TM.score(ref, { file: 'b', bpm: 128, loudness: -20 }, { lift: 0 });
  near(bare.score, 1);
  assert.strictEqual(bare.parts.key, null);
  // weights: key only
  const k = TM.score(ref, T('k', 100, '8A', -45, null), { weights: { key: 1, bpm: 0, energy: 0, tonal: 0 } });
  near(k.score, 1);
});

test('score bonus is added and clamped', () => {
  const ref = T('r', 128, '8A', -20, flat);
  const c = T('c', 128, '9A', -20, flat);
  const base = TM.score(ref, c).score;
  near(TM.score(ref, c, { bonus: () => 0.05 }).score, Math.min(1, base + 0.05));
  assert.strictEqual(TM.score(ref, T('d', 128, '8A', -20, flat), { bonus: () => 5 }).score, 1);
});

const LIB = [
  T('ref', 126, '8A', -20, flat),
  T('twin', 126, '8A', -19, flat),            // same key, same tempo, a touch louder: the best fit
  T('relative', 126, '8B', -20, flat),
  T('nextkey', 127, '9A', -20, flat),
  T('clash', 126, '3B', -20, flat),
  T('slow', 100, '8A', -20, flat),
  T('half', 63, '8A', -20, flat),
  T('quiet', 126, '8A', -40, flat),
];

test('rank puts the best match first on a fixed set', () => {
  const order = TM.rank(LIB[0], LIB).map(r => r.track.file);
  assert.strictEqual(order[0], 'twin');
  assert.ok(!order.includes('ref'));          // never suggests the reference itself
  assert.ok(order.indexOf('relative') < order.indexOf('clash'));
  assert.ok(order.indexOf('nextkey') < order.indexOf('slow'));
  assert.ok(order.indexOf('half') < order.indexOf('slow'));   // half time beats a tempo that cannot be matched
  assert.ok(order.indexOf('twin') < order.indexOf('quiet'));
});

test('pick honours exclusions and returns null when nothing is left', () => {
  assert.strictEqual(TM.pick(LIB[0], LIB, { exclude: new Set(['twin']) }).track.file, 'relative');
  assert.strictEqual(TM.pick(LIB[0], [LIB[0]]), null);
  assert.strictEqual(TM.pick(LIB[0], []), null);
});

test('rank is stable for equal scores', () => {
  const a = T('b-file', 126, '8A', -20, flat), b = T('a-file', 126, '8A', -20, flat);
  assert.deepStrictEqual(TM.rank(LIB[0], [a, b]).map(r => r.track.file), ['a-file', 'b-file']);
});

test('why line names the key, tempo and energy', () => {
  const r = TM.pick(LIB[0], [LIB[1]]);
  assert.match(r.why, /8A same key/);
  assert.match(r.why, /126 BPM/);
  assert.match(r.why, /energy/);
  assert.match(TM.pick(LIB[0], [LIB[6]]).why, /half time/);
});

test('random picks uniformly from the pool and honours exclude', () => {
  const pool = [T('a', 120), T('b', 120), T('c', 120)];
  assert.strictEqual(TM.random(pool, { rng: () => 0 }).file, 'a');
  assert.strictEqual(TM.random(pool, { rng: () => 0.999 }).file, 'c');
  assert.strictEqual(TM.random(pool, { rng: () => 0, exclude: new Set(['a']) }).file, 'b');
  assert.strictEqual(TM.random(pool, { exclude: new Set(['a', 'b', 'c']) }), null);
  assert.strictEqual(TM.random([]), null);
});

test('createUsed remembers tracks, persists, and resets', () => {
  const mem = {}; const st = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = v; } };
  const u = TM.createUsed(st, 'k');
  u.add('a.mp3'); u.add('b.mp3'); u.add('a.mp3');
  assert.strictEqual(u.size(), 2);
  assert.ok(TM.createUsed(st, 'k').has('b.mp3'));   // survives a reload
  assert.strictEqual(TM.random([{ file: 'a.mp3' }, { file: 'b.mp3' }], { exclude: u.files() }), null);   // nothing left to replay
  u.reset();
  assert.strictEqual(u.size(), 0);
  assert.strictEqual(TM.createUsed(st, 'k').size(), 0);
  assert.strictEqual(TM.createUsed(null, 'k').size(), 0);   // no storage is fine
});
