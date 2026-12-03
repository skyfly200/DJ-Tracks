// Run with: node --test code/app/tests/
const test = require('node:test');
const assert = require('node:assert');
const T = require('../tutor.js');
const data = require('../tutor_lessons.json');

// a fake desk: djDecks() list + a DJControls with only get() (anything else throws, so the tutor cannot write)
function fakeDesk() {
  const d = {
    decks: ['a', 'b', 'c', 'd'].map((id, i) => ({ id, visible: i < 2, file: null, playing: false, time: 0, duration: 0, bpm: null, master: false })),
    ctl: {}, extra: { a: {}, b: {} },
  };
  const controls = new Proxy({}, {
    get(_, name) {
      if (name === 'get') return id => { if (!(id in d.ctl) && !/^(deck|mixer)\./.test(id)) throw new Error('unknown control ' + id); return d.ctl[id]; };
      throw new Error('tutor touched controls.' + String(name));
    },
  });
  d.deck = id => d.decks.find(x => x.id === id);
  d.state = () => T.buildState({ decks: () => d.decks, get: id => controls.get(id), extra: id => d.extra[id] });
  return d;
}
function runner(lessons, desk, t0 = 0) {
  let clock = t0;
  const tutor = T.createTutor({ lessons, getState: desk.state, now: () => clock, storage: null });
  return { tutor, at: ms => { clock = ms; } };
}
const lesson = steps => [{ id: 'l', title: 'L', steps }];

test('conditions: truthy, comparisons, between, within, wildcard, combinators', () => {
  const s = { decks: { a: { playing: true, vol: -3 }, b: { playing: false, vol: -40 } }, x: 0.5 };
  const ev = c => T.evalCondition(c, s);
  assert.ok(ev({ path: 'decks.a.playing' }));
  assert.ok(!ev({ path: 'decks.b.playing' }));
  assert.ok(ev({ path: 'decks.b.playing', op: 'falsy' }));
  assert.ok(ev({ path: 'decks.b.vol', op: '<', value: -30 }));
  assert.ok(ev({ path: 'decks.a.vol', op: '>=', value: -3 }));
  assert.ok(ev({ path: 'x', op: 'between', value: [0.4, 0.6] }));
  assert.ok(!ev({ path: 'x', op: 'between', value: [0.6, 1] }));
  assert.ok(ev({ path: 'x', op: 'within', value: 0.45, tol: 0.1 }));
  assert.ok(ev({ path: 'decks.*.playing' }));                       // any deck
  assert.ok(!ev({ path: 'decks.*.vol', op: '>', value: 0 }));
  assert.ok(ev({ all: [{ path: 'decks.a.playing' }, { not: { path: 'decks.b.playing' } }] }));
  assert.ok(ev({ any: [{ path: 'decks.b.playing' }, { path: 'x', op: '==', value: 0.5 }] }));
  assert.ok(!ev({ path: 'decks.a.missing', op: '>', value: 0 }));    // missing never passes a numeric op
  assert.ok(!ev({ path: 'decks.a.bpm', op: '<', value: 5 }));
  assert.ok(!ev(null));
});

test('conditions: changed, rose and fell compare with the value when the step began', () => {
  const base = { v: 10, f: false }, now = { v: 12.5, f: true };
  assert.ok(T.evalCondition({ path: 'v', op: 'changed', tol: 1 }, now, base));
  assert.ok(!T.evalCondition({ path: 'v', op: 'changed', tol: 3 }, now, base));
  assert.ok(T.evalCondition({ path: 'f', op: 'changed' }, now, base));
  assert.ok(T.evalCondition({ path: 'v', op: 'rose', value: 2 }, now, base));
  assert.ok(!T.evalCondition({ path: 'v', op: 'rose', value: 3 }, now, base));
  assert.ok(T.evalCondition({ path: 'v', op: 'fell', value: 2 }, base, now));
});

test('buildState reads decks and controls, and never calls anything but get()', () => {
  const d = fakeDesk();
  Object.assign(d.deck('a'), { file: 'x.mp3', playing: true, time: 3, bpm: 124 });
  Object.assign(d.deck('b'), { file: 'y.mp3', playing: true, bpm: 125 });
  Object.assign(d.ctl, { 'deck.a.pfl': true, 'deck.a.eq.low': -12, 'deck.a.eq.low.kill': true, 'mixer.crossfader': 0.9 });
  d.extra.a = { loopOn: true, cues: 2 };
  const s = d.state();
  assert.strictEqual(s.decks.a.loaded, true);
  assert.strictEqual(s.decks.a.pfl, true);
  assert.strictEqual(s.decks.a.eq.low, -12);
  assert.strictEqual(s.decks.a.kill.low, true);
  assert.strictEqual(s.decks.a.loopOn, true);
  assert.strictEqual(s.decks.a.cues, 2);
  assert.strictEqual(s.decks.c.loaded, false);
  assert.strictEqual(s.mixer.crossfader, 0.9);
  assert.strictEqual(s.derived.bpmDiff, 1);
  assert.strictEqual(s.derived.bothPlaying, true);
  assert.strictEqual(s.derived.playingCount, 2);
});

test('buildState survives missing controls and an empty desk', () => {
  const s = T.buildState({ decks: () => [], get: () => { throw new Error('nope'); } });
  assert.strictEqual(s.decks.a.loaded, false);
  assert.strictEqual(s.derived.bpmDiff, null);
  assert.strictEqual(s.mixer.crossfader, 0.5);
});

test('a step completes when the desk state meets its condition', () => {
  const d = fakeDesk();
  const { tutor } = runner(lesson([
    { id: 'load', title: 'Load', text: 't', done: { path: 'decks.a.loaded' } },
    { id: 'play', title: 'Play', text: 't', done: { path: 'decks.a.playing' } },
  ]), d);
  assert.ok(tutor.start('l'));
  tutor.tick();
  assert.strictEqual(tutor.status().index, 0, 'nothing done yet');
  d.deck('a').file = 'x.mp3';
  tutor.tick();
  assert.strictEqual(tutor.status().index, 1);
  assert.deepStrictEqual(tutor.status().done, [true, false]);
  tutor.tick();
  assert.strictEqual(tutor.status().index, 1, 'still not playing');
  d.deck('a').playing = true;
  tutor.tick();
  const s = tutor.status();
  assert.ok(s.finished);
  assert.deepStrictEqual(s.done, [true, true]);
});

test('a step does not complete twice per tick, and a step already true at the start passes on the next tick', () => {
  const d = fakeDesk();
  d.deck('a').file = 'x.mp3'; d.deck('a').playing = true;
  const { tutor } = runner(lesson([
    { id: '1', title: 'one', text: 't', done: { path: 'decks.a.loaded' } },
    { id: '2', title: 'two', text: 't', done: { path: 'decks.a.playing' } },
  ]), d);
  tutor.start('l');
  tutor.tick();
  assert.strictEqual(tutor.status().index, 1);
  tutor.tick();
  assert.ok(tutor.status().finished);
});

test('hold: the condition must stay true, and a dip resets the timer', () => {
  const d = fakeDesk();
  const { tutor, at } = runner(lesson([{ id: 'h', title: 'H', text: 't', done: { path: 'decks.a.playing' }, hold: 1000 }]), d);
  tutor.start('l');
  d.deck('a').playing = true;
  at(0); tutor.tick();
  assert.ok(tutor.status().holding);
  at(600); tutor.tick();
  d.deck('a').playing = false;
  at(700); tutor.tick();
  assert.ok(!tutor.status().holding);
  d.deck('a').playing = true;
  at(800); tutor.tick();
  at(1700); tutor.tick();
  assert.ok(!tutor.status().finished, 'only 900 ms since the dip');
  at(1800); tutor.tick();
  assert.ok(tutor.status().finished);
});

test('rose is measured from the moment the step began, so old state does not count', () => {
  const d = fakeDesk();
  d.extra.a = { cues: 3 };                       // three cues were already saved for this track
  const { tutor } = runner(lesson([{ id: 'c', title: 'C', text: 't', done: { path: 'decks.a.cues', op: 'rose', value: 1 } }]), d);
  tutor.start('l');
  tutor.tick();
  assert.ok(!tutor.status().finished);
  d.extra.a = { cues: 4 };
  tutor.tick();
  assert.ok(tutor.status().finished);
});

test('manual steps wait for next(); skip and back move around', () => {
  const d = fakeDesk();
  const { tutor } = runner(lesson([
    { id: 'm', title: 'M', text: 't' },
    { id: 'n', title: 'N', text: 't', done: { path: 'decks.a.playing' } },
  ]), d);
  tutor.start('l');
  tutor.tick(); tutor.tick();
  assert.strictEqual(tutor.status().index, 0);
  assert.ok(tutor.status().step.manual);
  tutor.next();
  assert.strictEqual(tutor.status().index, 1);
  tutor.back();
  assert.strictEqual(tutor.status().index, 0);
  assert.deepStrictEqual(tutor.status().done, [false, false]);
  tutor.next(); tutor.next();                    // skipping the last step finishes the lesson
  assert.ok(tutor.status().finished);
  tutor.back();
  assert.ok(!tutor.status().finished);
});

test('completed lessons are remembered in storage', () => {
  const mem = {}, storage = { getItem: k => mem[k] || null, setItem: (k, v) => { mem[k] = v; } };
  const d = fakeDesk();
  const mk = () => T.createTutor({ lessons: lesson([{ id: 's', title: 'S', text: 't', done: { path: 'decks.a.loaded' } }]), getState: d.state, storage, now: () => 1 });
  const t1 = mk();
  assert.ok(!t1.list()[0].completed);
  d.deck('a').file = 'x';
  t1.start('l'); t1.tick();
  assert.ok(t1.list()[0].completed);
  assert.ok(mk().list()[0].completed, 'a new tutor reads it back');
  t1.resetProgress();
  assert.ok(!mk().list()[0].completed);
});

test('listeners hear start, step, complete and stop; start of an unknown lesson is refused', () => {
  const d = fakeDesk();
  const { tutor } = runner(lesson([{ id: 'a', title: 'A', text: 't', done: { path: 'decks.a.loaded' } }, { id: 'b', title: 'B', text: 't', done: { path: 'decks.a.playing' } }]), d);
  const seen = [];
  tutor.on(type => seen.push(type));
  assert.strictEqual(tutor.start('nope'), false);
  tutor.start('l');
  d.deck('a').file = 'x'; tutor.tick();
  d.deck('a').playing = true; tutor.tick();
  tutor.stop();
  assert.deepStrictEqual(seen, ['start', 'step', 'complete', 'stop']);
});

test('shipped lessons are valid and every condition path exists in the state snapshot', () => {
  assert.deepStrictEqual(T.checkLessons(data.lessons), []);
  const state = fakeDesk().state();
  data.lessons.forEach(l => l.steps.forEach(s => {
    if (!s.done) return;
    T.conditionPaths(s.done).forEach(c => {
      const paths = T.expandPath(state, c.path);
      assert.ok(paths.length && paths.every(p => p.reduce((v, k) => (v == null ? v : v[k]), state) !== undefined),
        `${l.id}/${s.id}: path ${c.path} is not in the state snapshot`);
    });
  }));
});

test('checkLessons reports bad lesson data', () => {
  const bad = [{ id: 'x', title: 'X', steps: [{ id: 's', title: 'S' }, { id: 's', title: 'T', text: 't', done: { path: 'a', op: 'weird' } }] }];
  const p = T.checkLessons(bad).join('\n');
  assert.match(p, /needs title and text/);
  assert.match(p, /duplicate id/);
  assert.match(p, /unknown op weird/);
  assert.deepStrictEqual(T.checkLessons([]), ['no lessons']);
});

test('walkthrough: the Match two tempos lesson finishes from a scripted session', () => {
  const d = fakeDesk();
  let clock = 0;
  const tutor = T.createTutor({ lessons: data.lessons, getState: d.state, now: () => clock, storage: null });
  tutor.start('match-tempo');
  const step = (fn, ms = 250) => { fn(); clock += ms; tutor.tick(); };
  step(() => Object.assign(d.deck('a'), { file: 'a', bpm: 120 }));
  assert.strictEqual(tutor.status().index, 0, 'needs B too');
  step(() => Object.assign(d.deck('b'), { file: 'b', bpm: 126 }));
  step(() => { d.deck('a').playing = true; });
  step(() => { d.deck('b').playing = true; });
  assert.strictEqual(tutor.status().step.id, 'match');
  step(() => {}, 2000);
  assert.strictEqual(tutor.status().step.id, 'match', 'tempos still 6 BPM apart');
  step(() => { d.deck('b').bpm = 120.2; });
  step(() => {}, 1600);
  assert.strictEqual(tutor.status().step.id, 'stay');
  step(() => { d.deck('b').time = 11; });
  assert.ok(tutor.status().finished);
});
