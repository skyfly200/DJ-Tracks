const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../drills.js');

// a 120 BPM grid: a beat every 0.5 s, 200 beats
const grid = Array.from({ length: 200 }, (_, i) => i * 0.5);
const deck = (o) => Object.assign({ visible: true, loaded: true, playing: true, time: 10, bpm: 120, trackBpm: 120, rate: 1, beats: grid,
  master: false, cuePt: 0, cues: {}, loop: { on: false, inT: null, outT: null } }, o);
const state = (decks, xf) => ({ decks: Object.assign({ a: deck({ loaded: false, playing: false }), b: deck({ loaded: false, playing: false }),
  c: deck({ loaded: false, playing: false }), d: deck({ loaded: false, playing: false }) }, decks), crossfader: xf === undefined ? 0.5 : xf });
const get = id => D.DRILLS.find(d => d.id === id);

test('scoreBand: perfect inside, zero outside, linear between', () => {
  assert.equal(D.scoreBand(0.05, 0.1, 1), 1);
  assert.equal(D.scoreBand(1, 0.1, 1), 0);
  assert.ok(Math.abs(D.scoreBand(0.55, 0.1, 1) - 0.5) < 1e-9);
  assert.ok(Math.abs(D.scoreBand(-0.55, 0.1, 1) - 0.5) < 1e-9);
  assert.equal(D.scoreBand(null, 0.1, 1), 0);
});

test('gradeFor bands', () => {
  assert.equal(D.gradeFor(95), 'Locked in');
  assert.equal(D.gradeFor(80), 'Solid');
  assert.equal(D.gradeFor(60), 'Getting there');
  assert.equal(D.gradeFor(10), 'Keep practising');
});

test('buildDrillState: fills missing decks, tolerates a missing control', () => {
  const s = D.buildDrillState({ rows: () => [{ id: 'a', visible: true, file: 'x', playing: true, bpm: 128, beats: [0] }], get: () => { throw new Error('no'); } });
  assert.equal(s.decks.a.loaded, true);
  assert.equal(s.decks.a.beats, null);   // a one-beat grid is no grid
  assert.equal(s.decks.b.loaded, false);
  assert.equal(s.crossfader, 0.5);
});

test('tempo: waits for two playing decks', () => {
  const r = get('tempo').create();
  assert.equal(r.feed(state({ a: deck({}) }), 0).phase, 'blocked');
});

test('tempo: perfectly matched scores 100, far apart scores 0', () => {
  function run(bBpm) {
    const r = get('tempo').create(); let v;
    for (let t = 0; t <= 20000; t += 100) v = r.feed(state({ a: deck({}), b: deck({ bpm: bBpm }) }), t);
    return v;
  }
  assert.equal(run(120).phase, 'done');
  assert.equal(run(120).result.score, 100);
  assert.equal(run(124).result.score, 0);
  const mid = run(120.5).result.score;
  assert.ok(mid > 60 && mid < 95, 'half a BPM off scores mid-range, got ' + mid);
});

test('tempo: only the last 10 s count', () => {
  const r = get('tempo').create(); let v;
  for (let t = 0; t <= 20000; t += 100) v = r.feed(state({ a: deck({}), b: deck({ bpm: t < 9000 ? 130 : 120 }) }), t);
  assert.equal(v.result.score, 100);
  assert.match(v.result.details[2].value, /^9\.0 s in/);
});

test('tempo: a deck stopped in the scored window earns nothing for that time', () => {
  const r = get('tempo').create(); let v;
  for (let t = 0; t <= 20000; t += 100) v = r.feed(state({ a: deck({}), b: deck({ playing: t < 15000 }) }), t);
  assert.ok(v.result.score >= 45 && v.result.score <= 55, 'got ' + v.result.score);
});

test('align: same phase is 100, a quarter beat off is 0', () => {
  function run(bTime) {
    const r = get('align').create(); let v;
    for (let t = 0; t <= 25000; t += 100) v = r.feed(state({ a: deck({ time: 10 }), b: deck({ time: bTime }) }), t);
    return v.result.score;
  }
  assert.equal(run(20), 100);          // beats coincide
  assert.equal(run(20.125), 0);        // 125 ms = 0.25 beat at 120 BPM
  const near = run(20.05);             // 50 ms off
  assert.ok(near > 40 && near < 80, 'got ' + near);
});

test('align: needs beat grids', () => {
  const r = get('align').create();
  assert.equal(r.feed(state({ a: deck({}), b: deck({ beats: null }) }), 0).phase, 'blocked');
});

function fade(xfs, timeAtEnd, extra) {
  const r = get('crossfader').create(); let v, t = 0;
  v = r.feed(state({ a: deck({ time: 10 }) }, xfs[0]), t);
  for (let i = 1; i < xfs.length; i++) {
    t += 100;
    const last = i === xfs.length - 1;
    v = r.feed(state({ a: deck({ time: last ? timeAtEnd : 10 + i * 0.1 }) }, xfs[i]), t);
  }
  return v;
}

test('crossfader: parks first', () => {
  const r = get('crossfader').create();
  assert.equal(r.feed(state({ a: deck({}) }, 0.5), 0).message, 'Park the crossfader fully to one side.');
});

test('crossfader: smooth move landing on a beat scores 100', () => {
  const v = fade([0, 0.2, 0.4, 0.6, 0.8, 1], 12.0);
  assert.equal(v.phase, 'done');
  assert.equal(v.result.score, 100);
});

test('crossfader: landing half a beat off is heavily penalised', () => {
  const v = fade([0, 0.2, 0.4, 0.6, 0.8, 1], 12.25);
  assert.ok(v.result.score <= 30, 'got ' + v.result.score);
});

test('crossfader: wobble costs points, a clean move does not', () => {
  const clean = fade([1, 0.8, 0.6, 0.4, 0.2, 0], 12.0).result.score;
  const wobbly = fade([1, 0.7, 0.8, 0.5, 0.6, 0.3, 0.4, 0.2, 0], 12.0).result.score;
  assert.equal(clean, 100);
  assert.ok(wobbly < clean);
});

test('crossfader: abandoning the move resets it, and idling ends at 0', () => {
  const r = get('crossfader').create();
  r.feed(state({ a: deck({}) }, 0), 0);
  r.feed(state({ a: deck({}) }, 0.5), 100);
  const back = r.feed(state({ a: deck({}) }, 0), 2000);
  assert.equal(back.phase, 'live');
  const r2 = get('crossfader').create();
  r2.feed(state({ a: deck({}) }, 0), 0);
  const v = r2.feed(state({ a: deck({}) }, 0), 41000);
  assert.equal(v.phase, 'done');
  assert.equal(v.result.score, 0);
});

function loopRun(inT, outT) {
  const r = get('loop').create();
  r.feed(state({ a: deck({}) }), 0);
  return r.feed(state({ a: deck({ loop: { on: true, inT, outT } }) }), 1000);
}

test('loop: exactly 4 beats on the grid scores 100', () => {
  const v = loopRun(8, 10);
  assert.equal(v.phase, 'done');
  assert.equal(v.result.score, 100);
});

test('loop: 3.4 beats long earns nothing for length, only for the start', () => {
  const v = loopRun(8, 9.7);
  assert.equal(v.result.score, 50);
});

test('loop: starting between beats costs half the score', () => {
  const v = loopRun(8.25, 10.25);   // right length, a half beat late
  assert.equal(v.result.score, 50);
});

test('loop: an existing loop is ignored until it changes', () => {
  const r = get('loop').create();
  const lp = { on: true, inT: 8, outT: 10 };
  assert.equal(r.feed(state({ a: deck({ loop: lp }) }), 0).phase, 'live');
  assert.equal(r.feed(state({ a: deck({ loop: lp }) }), 500).phase, 'live');
  assert.equal(r.feed(state({ a: deck({ loop: { on: true, inT: 12, outT: 14 } }) }), 900).phase, 'done');
});

test('loop: times out with 0', () => {
  const r = get('loop').create();
  r.feed(state({ a: deck({}) }), 0);
  assert.equal(r.feed(state({ a: deck({}) }), 46000).result.score, 0);
});

function cueRun(sec, key) {
  const r = get('cue').create();
  r.feed(state({ a: deck({ playing: false }) }), 0);
  const d = key === 'cuePt' ? deck({ playing: false, cuePt: sec }) : deck({ cues: { 1: sec } });
  return r.feed(state({ a: d }), 1000);
}

test('cue: on a bar line scores 100, on beat 2 scores 0', () => {
  assert.equal(cueRun(8, 'pad').result.score, 100);       // beat 16 = a bar line
  const wrong = cueRun(8.5, 'pad');                        // beat 17 = beat 2 of the bar
  assert.equal(wrong.result.score, 0);
  assert.match(wrong.result.details[1].value, /beat 2 of the bar/);
});

test('cue: a small miss is partly forgiven, and the cue point counts too', () => {
  const v = cueRun(8.1, 'cuePt');   // 100 ms late of 500 ms beat
  assert.ok(v.result.score > 10 && v.result.score < 90, 'got ' + v.result.score);
  assert.match(v.result.details[0].value, /\+100 ms after/);
});

test('cue: pads that were already set do not count', () => {
  const r = get('cue').create();
  assert.equal(r.feed(state({ a: deck({ cues: { 1: 8.5 } }) }), 0).phase, 'live');
  assert.equal(r.feed(state({ a: deck({ cues: { 1: 8.5 } }) }), 500).phase, 'live');
});

test('session: runs a drill, keeps the best score, and ignores ticks after the end', () => {
  const store = {}; let t = 0;
  const st = { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } };
  const mk = () => D.createDrillSession({ getState: () => state({ a: deck({}), b: deck({}) }), now: () => t, storage: st });
  const s = mk(), events = [];
  s.on(e => events.push(e));
  assert.equal(s.start('nope'), false);
  s.start('tempo');
  for (t = 0; t <= 20000; t += 100) s.tick();
  const st1 = s.status();
  assert.equal(st1.view.phase, 'done');
  assert.equal(st1.view.result.score, 100);
  assert.equal(st1.view.result.newBest, true);
  assert.equal(events.filter(e => e === 'done').length, 1);
  s.tick(); s.tick();
  assert.equal(events.filter(e => e === 'done').length, 1);
  s.stop();
  assert.equal(s.list().find(d => d.id === 'tempo').best, 100);
  assert.equal(mk().list().find(d => d.id === 'tempo').best, 100);   // survives a reload
  assert.equal(s.list().find(d => d.id === 'tempo').plays, 1);
});

test('session: a worse run does not lower the best', () => {
  let t = 0, b = 120;
  const s = D.createDrillSession({ getState: () => state({ a: deck({}), b: deck({ bpm: b }) }), now: () => t, storage: null });
  s.start('tempo'); for (t = 0; t <= 20000; t += 100) s.tick();
  b = 125; s.restart(); for (t = 30000; t <= 50000; t += 100) s.tick();
  assert.equal(s.status().view.result.score, 0);
  assert.equal(s.status().view.result.newBest, false);
  assert.equal(s.list().find(d => d.id === 'tempo').best, 100);
});

test('every drill has what the panel needs', () => {
  const ids = new Set();
  D.DRILLS.forEach(d => { assert.ok(d.id && d.title && d.summary && d.how && typeof d.create === 'function'); assert.ok(!ids.has(d.id)); ids.add(d.id); });
  assert.equal(D.DRILLS.length, 5);
});
