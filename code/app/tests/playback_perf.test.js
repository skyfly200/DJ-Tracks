const test = require('node:test');
const assert = require('node:assert');
const PP = require('../playback_perf.js');
const EB = require('../envelope.js');

test('modes map to AudioContext latency hints, and unknown values fall back to Balanced', () => {
  assert.strictEqual(PP.settings('low').latencyHint, 'interactive');
  assert.strictEqual(PP.settings('balanced').latencyHint, 'balanced');
  assert.strictEqual(PP.settings('safe').latencyHint, 'playback');
  assert.strictEqual(PP.normalize('bogus'), 'balanced');
  assert.strictEqual(PP.normalize(undefined), 'balanced');
  assert.strictEqual(PP.normalize('toString'), 'balanced');
});

test('Safe mode skips the fine waveform and the scope; the others keep them', () => {
  assert.strictEqual(PP.settings('safe').envelope, false);
  assert.strictEqual(PP.settings('safe').scope, false);
  assert.ok(PP.settings('low').envelope && PP.settings('balanced').scope);
  assert.ok(PP.settings('safe').frameMs > PP.settings('balanced').frameMs && PP.settings('balanced').frameMs > PP.settings('low').frameMs);
});

test('the mode is saved and loaded, and a broken storage gives the default', () => {
  const mem = {}; const st = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = v; } };
  assert.strictEqual(PP.load(st), 'balanced');
  PP.save(st, 'safe');
  assert.strictEqual(PP.load(st), 'safe');
  PP.save(st, 'nonsense');
  assert.strictEqual(PP.load(st), 'balanced');
  assert.strictEqual(PP.load({ getItem() { throw new Error('denied'); } }), 'balanced');
  assert.strictEqual(PP.load(null), 'balanced');
});

test('the LRU drops the oldest entries over the byte limit, and a read keeps an entry fresh', () => {
  const c = PP.createLru(100);
  c.set('a', 1, 40); c.set('b', 2, 40);
  assert.strictEqual(c.get('a'), 1);          // a is now newer than b
  c.set('c', 3, 40);                          // 120 > 100: b goes
  assert.ok(c.has('a') && c.has('c') && !c.has('b'));
  assert.strictEqual(c.cost, 80);
  c.set('big', 4, 500);                       // never evicts the only entry left
  assert.ok(c.has('big') && c.size === 1);
});

test('the LRU can also limit the number of entries', () => {
  const c = PP.createLru(Infinity, 2);
  c.set('a', 1, 0); c.set('b', 2, 0); c.set('c', 3, 0);
  assert.ok(!c.has('a') && c.has('b') && c.has('c'));
});

test('a resting deck redraws only on change or after the idle time', () => {
  assert.ok(PP.needsRedraw(true, 'x', 'x', 0, 500));
  assert.ok(!PP.needsRedraw(false, 'x', 'x', 100, 500));
  assert.ok(PP.needsRedraw(false, 'y', 'x', 0, 500));
  assert.ok(PP.needsRedraw(false, 'x', 'x', 600, 500));
});

test('envelope: peaks are normalised, levels halve down to 256 bins, and the loud part is taller', async () => {
  const n = 64 * 4096, l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) { const amp = i < n / 2 ? 0.8 : 0.2; l[i] = amp * Math.sin(i / 7); r[i] = l[i]; }
  const env = await EB.build([l, r]);
  assert.strictEqual(env.bins, 4096);
  assert.strictEqual(env.levels[0].mx.length, 4096);
  assert.strictEqual(env.levels[env.levels.length - 1].mx.length, 256);
  assert.ok(Math.max(...env.levels[0].mx) <= 1 + 1e-6);
  assert.ok(env.levels[0].mx[100] > env.levels[0].mx[3000] * 2);
  assert.ok(env.levels[0].ms[100] > env.levels[0].ms[3000]);
});

test('envelope: silence and empty input do not produce NaN', async () => {
  for (const chs of [[new Float32Array(1000)], []]) {
    const env = await EB.build(chs);
    assert.ok(env.levels[0].mx.every(v => Number.isFinite(v)) && env.levels[0].ms.every(v => Number.isFinite(v)));
  }
});

test('envelope: a yield function is called on long tracks', async () => {
  let calls = 0;
  await EB.build([new Float32Array(64 * 40000)], 0, async () => { calls++; });
  assert.ok(calls >= 2);
});
