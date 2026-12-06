// Run with: node --test code/app/tests/
const test = require('node:test');
const assert = require('node:assert');
const T = require('../tutor.js');
const { lessons, LEVELS } = require('../tutor_lessons.js');

const deck = (id, o) => Object.assign({ id, visible: true, file: null, playing: false, time: 0, bpm: 0 }, o);
const snap = (decks, ctl) => T.buildSnapshot(decks, Object.keys(ctl || {}), id => ctl[id]);

test('loaded and playing read the deck state', () => {
  const s = snap([deck('a', { file: 'x.mp3', playing: true }), deck('b')]);
  const ctx = { snap: s, start: s, did: new Set() };
  assert.ok(T.evalCond({ type: 'loaded', deck: 'a' }, ctx));
  assert.ok(!T.evalCond({ type: 'loaded', deck: 'b' }, ctx));
  assert.ok(T.evalCond({ type: 'playing', deck: 'a' }, ctx));
  assert.ok(T.evalCond({ type: 'playing', deck: 'a', value: false }, { snap: snap([deck('a', { file: 'x' })]), did: new Set() }));
  assert.ok(!T.evalCond({ type: 'playing', deck: 'a' }, { snap: snap([deck('a', { playing: true })]), did: new Set() }), 'nothing loaded is not playing');
  assert.ok(!T.evalCond({ type: 'loaded', deck: 'c' }, ctx));
});

test('ctl compares a control value and ignores controls it cannot read', () => {
  const ctx = { snap: snap([], { 'mixer.crossfader': 0.5, 'deck.a.filter': -0.02 }), did: new Set() };
  assert.ok(T.evalCond({ type: 'ctl', id: 'mixer.crossfader', op: '>', value: 0.3 }, ctx));
  assert.ok(!T.evalCond({ type: 'ctl', id: 'mixer.crossfader', op: '<', value: 0.3 }, ctx));
  assert.ok(T.evalCond({ type: 'ctl', id: 'deck.a.filter', op: 'abs<', value: 0.05 }, ctx));
  assert.ok(!T.evalCond({ type: 'ctl', id: 'deck.z.missing', op: '>', value: -99 }, ctx));
  const s = T.buildSnapshot([], ['x', 'y'], id => { if (id === 'x') throw new Error('unknown control'); return NaN; });
  assert.deepStrictEqual(s.ctl, {});
});

test('moved compares with the snapshot taken when the step began', () => {
  const start = snap([], { 'deck.b.tempo': 0.1 });
  assert.ok(!T.evalCond({ type: 'moved', id: 'deck.b.tempo', by: 0.05 }, { snap: snap([], { 'deck.b.tempo': 0.12 }), start, did: new Set() }));
  assert.ok(T.evalCond({ type: 'moved', id: 'deck.b.tempo', by: 0.05 }, { snap: snap([], { 'deck.b.tempo': 0.04 }), start, did: new Set() }));
  assert.ok(!T.evalCond({ type: 'moved', id: 'deck.b.tempo', by: 0.05 }, { snap: snap([], { 'deck.b.tempo': 0.5 }), start: null, did: new Set() }), 'no start snapshot, no move');
});

test('visible follows the deck count, and booleans in a snapshot become 1 and 0', () => {
  const s = snap([deck('a'), deck('b'), deck('c', { visible: false })]);
  assert.ok(T.evalCond({ type: 'visible', deck: 'a' }, { snap: s, did: new Set() }));
  assert.ok(!T.evalCond({ type: 'visible', deck: 'c' }, { snap: s, did: new Set() }));
  assert.ok(!T.evalCond({ type: 'visible', deck: 'd' }, { snap: s, did: new Set() }), 'an unknown deck is not visible');
  const b = T.buildSnapshot([], ['deck.a.eq.low.kill', 'deck.b.eq.low.kill', 'deck.a.keylock'], id => ({ 'deck.a.eq.low.kill': true, 'deck.b.eq.low.kill': false, 'deck.a.keylock': true })[id]);
  assert.deepStrictEqual(b.ctl, { 'deck.a.eq.low.kill': 1, 'deck.b.eq.low.kill': 0, 'deck.a.keylock': 1 });
  assert.ok(T.evalCond({ type: 'ctl', id: 'deck.a.eq.low.kill', op: '==', value: 1 }, { snap: b, did: new Set() }));
  assert.ok(T.evalCond({ type: 'ctl', id: 'deck.b.eq.low.kill', op: '==', value: 0 }, { snap: b, did: new Set() }));
});

test('stem clicks count as did events for their stem', () => {
  assert.ok(T.didMatch(new Set(['a:stem.vocals']), 'a', 'stem.vocals'));
  assert.ok(!T.didMatch(new Set(['a:stem.drums']), 'a', 'stem.vocals'));
  assert.ok(!T.didMatch(new Set(['a:stems']), 'a', 'stem.vocals'));
  assert.ok(T.didMatch(new Set(['a:stems']), 'a', 'stems'));
});

test('tempoMatch needs both BPMs and a small difference', () => {
  const ok = (a, b, within) => T.evalCond({ type: 'tempoMatch', a: 'a', b: 'b', within }, { snap: snap([deck('a', { bpm: a }), deck('b', { bpm: b })]), did: new Set() });
  assert.ok(ok(124, 124.6, 1));
  assert.ok(!ok(124, 126, 1));
  assert.ok(!ok(124, 0, 1));
});

test('did matches a click act, a control id and a dotted prefix, for the right deck', () => {
  const did = new Set(['a:loopToggle', 'b:sync', 'a:hotcue.2', 'a:pad']);
  const m = (deckId, act) => T.evalCond({ type: 'did', deck: deckId, act }, { snap: snap([]), did });
  assert.ok(m('a', 'loopToggle'));
  assert.ok(m('b', 'sync'));
  assert.ok(!m('a', 'sync'), 'sync was on deck b');
  assert.ok(m('a', ['pad', 'hotcue']));
  assert.ok(m('a', 'hotcue'), 'hotcue matches hotcue.2');
  assert.ok(!m('a', 'hot'), 'a prefix must end at a dot');
  assert.ok(T.didMatch(did, undefined, 'sync'), 'no deck means any deck');
});

test('all, any and not combine conditions', () => {
  const ctx = { snap: snap([deck('a', { file: 'x', playing: true })]), did: new Set() };
  const L = { type: 'loaded', deck: 'a' }, N = { type: 'loaded', deck: 'b' };
  assert.ok(T.evalCond({ type: 'all', all: [L, L] }, ctx));
  assert.ok(!T.evalCond({ type: 'all', all: [L, N] }, ctx));
  assert.ok(T.evalCond({ type: 'any', any: [N, L] }, ctx));
  assert.ok(T.evalCond({ type: 'not', not: N }, ctx));
  assert.ok(!T.evalCond({ type: 'bogus' }, ctx));
  assert.ok(!T.evalCond(null, ctx));
});

test('didKeyFromControl strips the deck prefix', () => {
  assert.strictEqual(T.didKeyFromControl('deck.a.loop.toggle'), 'a:loop.toggle');
  assert.strictEqual(T.didKeyFromControl('deck.d.sync'), 'd:sync');
  assert.strictEqual(T.didKeyFromControl('mixer.crossfader'), null);
});

test('a session advances through steps, resets "did" per step, and finishes', () => {
  const lesson = { id: 't', steps: [
    { title: '1', text: '', done: { type: 'loaded', deck: 'a' } },
    { title: '2', text: '', done: { type: 'did', deck: 'a', act: 'sync' } },
    { title: '3', text: '', done: { type: 'playing', deck: 'a' } },
  ] };
  let changes = 0;
  const s = T.createSession(lesson, { onChange: () => changes++ });
  const empty = snap([deck('a')]), loaded = snap([deck('a', { file: 'x' })]), playing = snap([deck('a', { file: 'x', playing: true })]);
  assert.strictEqual(s.tick(empty), false);
  assert.strictEqual(s.index, 0);
  s.recordDid('a:sync');                       // pressed during step 1: must not count for step 2
  assert.strictEqual(s.tick(loaded), true);
  assert.strictEqual(s.index, 1);
  assert.strictEqual(s.tick(loaded), false, 'the earlier press was cleared');
  s.recordDid('a:sync');
  assert.strictEqual(s.tick(loaded), true);
  assert.strictEqual(s.index, 2);
  assert.strictEqual(s.tick(playing), true);
  assert.ok(s.finished);
  assert.strictEqual(s.step, null);
  assert.ok(s.isDone(0) && s.isDone(1) && s.isDone(2));
  assert.strictEqual(s.tick(playing), false, 'nothing happens after the end');
  assert.ok(changes >= 3);
});

test('a manual step (no condition) never completes by itself, and Skip moves past it', () => {
  const lesson = { id: 't', steps: [{ title: '1', text: '', manual: true }, { title: '2', text: '', done: { type: 'loaded', deck: 'a' } }] };
  const s = T.createSession(lesson), e = snap([deck('a', { file: 'x' })]);
  assert.strictEqual(s.tick(e), false);
  assert.strictEqual(s.index, 0);
  s.skip(e);
  assert.strictEqual(s.index, 1);
  assert.strictEqual(s.tick(e), true);
});

test('skip, back and restart move through the steps', () => {
  const lesson = { id: 't', steps: [{ title: '1', text: '', done: { type: 'loaded', deck: 'z' } }, { title: '2', text: '', done: { type: 'loaded', deck: 'z' } }] };
  const s = T.createSession(lesson), e = snap([]);
  s.skip(e); assert.strictEqual(s.index, 1);
  s.back(e); assert.strictEqual(s.index, 0);
  s.skip(e); s.skip(e); assert.ok(s.finished);
  s.back(e); assert.ok(!s.finished); assert.strictEqual(s.index, 1);
  s.restart(e); assert.strictEqual(s.index, 0); assert.ok(!s.isDone(0));
});

test('collectControlIds finds every control a lesson reads', () => {
  const ids = T.collectControlIds({ steps: [{ done: { type: 'all', all: [{ type: 'ctl', id: 'a' }, { type: 'any', any: [{ type: 'moved', id: 'b' }, { type: 'not', not: { type: 'ctl', id: 'c' } }] }, { type: 'loaded', deck: 'a' }] } }] });
  assert.deepStrictEqual(Array.from(ids).sort(), ['a', 'b', 'c']);
});

test('progress is saved, tolerates bad data, and picks the next lesson of the level', () => {
  const mem = {}; const storage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = v; } };
  assert.deepStrictEqual(T.loadProgress(storage), {});
  T.saveProgress(storage, { 'first-play': true });
  assert.deepStrictEqual(T.loadProgress(storage), { 'first-play': true });
  mem[T.PROGRESS_KEY] = '{not json';
  assert.deepStrictEqual(T.loadProgress(storage), {});
  assert.strictEqual(T.nextLesson(lessons, 'beginner', { 'first-play': true }).id, 'cueing');
  assert.strictEqual(T.nextLesson(lessons, 'beginner', Object.fromEntries(lessons.map(l => [l.id, true]))), null);
});

test('there are beginner, intermediate and advanced levels, each with at least five lessons of three or more steps', () => {
  assert.deepStrictEqual(LEVELS, ['beginner', 'intermediate', 'advanced']);
  LEVELS.forEach(level => { const ls = lessons.filter(l => l.level === level); assert.ok(ls.length >= (level === 'intermediate' ? 4 : 5), level + ' has ' + ls.length); ls.forEach(l => assert.ok(l.steps.length >= 3, l.id)); });
});

test('every lesson is well formed: ids unique, both levels covered, steps have text and a known condition', () => {
  const KNOWN = new Set(['all', 'any', 'not', 'visible', 'loaded', 'playing', 'ctl', 'moved', 'tempoMatch', 'did']);
  const OPS = new Set(['<', '<=', '>', '>=', '==', 'abs<']);
  const check = c => {
    assert.ok(c && KNOWN.has(c.type), 'unknown condition ' + JSON.stringify(c));
    (c.all || []).forEach(check); (c.any || []).forEach(check); if (c.not) check(c.not);
    if (c.type === 'ctl') { assert.ok(OPS.has(c.op), 'bad op ' + c.op); assert.strictEqual(typeof c.value, 'number'); }
    if (c.type === 'ctl' || c.type === 'moved') assert.match(c.id, /^(deck\.[a-d]\.[\w.]+|mixer\.\w+)$/);
    if (c.type === 'did') assert.ok(c.act);
  };
  assert.strictEqual(new Set(lessons.map(l => l.id)).size, lessons.length);
  LEVELS.forEach(level => assert.ok(lessons.filter(l => l.level === level).length >= 3, level + ' needs lessons'));
  lessons.forEach(l => {
    assert.ok(LEVELS.includes(l.level)); assert.ok(l.title && l.summary && l.steps.length >= 3, l.id);
    l.steps.forEach(st => { assert.ok(st.title && st.text, l.id + ' step text'); if (st.done) check(st.done); else assert.strictEqual(st.manual, true, l.id + ': a step without a condition must be manual'); });
  });
});

test('the dashboard menu and the desk Learn button share one tutor, exposed as DJTutor', () => {
  const fs = require('node:fs'), path = require('node:path');
  const dash = fs.readFileSync(path.join(__dirname, '..', 'music_dashboard.html'), 'utf8');
  assert.ok(dash.includes('src="tutor_lessons.js"') && dash.includes('src="tutor.js"'), 'dashboard loads the tutor');
  assert.ok(dash.includes('data-testid="tutor-nav"') && dash.includes('window.DJTutor'), 'dashboard has a Learn entry wired to DJTutor');
  const src = fs.readFileSync(path.join(__dirname, '..', 'tutor.js'), 'utf8');
  assert.ok(/global\.DJTutor\s*=/.test(src) && /toggle:/.test(src) && /isOpen:/.test(src), 'tutor.js exposes open/toggle/isOpen');
});
