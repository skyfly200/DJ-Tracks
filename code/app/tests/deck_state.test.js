// Run with: node --test code/app/tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const DS = require('../deck_state.js');

const mem = (init) => { const m = new Map(Object.entries(init || {})); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
const good = () => ({
  decks: { a: { file: 'x.mp3', pos: 42.5, rate: 1.05, tempoRange: 0.16, tempoRangeV: 2, keylock: false, gain: 3, eq: { low: -2, mid: 0, high: 4 }, kill: { low: true, mid: false, high: false },
    filter: -0.4, fx: 0.3, fxType: 'Echo', vol: -6, loop: { inT: 10, outT: 20, on: true } } },
  xfader: 0.25, master: -3,
});

test('a saved state round-trips unchanged', () => {
  const st = mem(); const store = DS.createStore(st);
  assert.equal(store.save(good()), true);
  const back = store.load();
  assert.deepEqual(back.decks.a, Object.assign({ }, good().decks.a));
  assert.equal(back.xfader, 0.25); assert.equal(back.master, -3);
  assert.deepEqual(Object.keys(back.decks), ['a']);
});

test('missing, empty or corrupt storage gives an empty state', () => {
  const empty = { decks: {}, xfader: null, master: null };
  assert.deepEqual(DS.createStore(mem()).load(), empty);
  assert.deepEqual(DS.createStore(null).load(), empty);
  for (const bad of ['{', 'null', '[]', '42', '"x"', '{"v":99,"decks":{}}', '{"decks":{}}'])
    assert.deepEqual(DS.createStore(mem({ djDeckState: bad })).load(), empty, bad);
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); }, removeItem() { throw new Error('x'); } };
  assert.deepEqual(DS.createStore(throwing).load(), empty);
  assert.equal(DS.createStore(throwing).save(good()), false);   // no throw
  DS.createStore(throwing).clear();
});

test('bad fields are dropped or clamped, never passed through', () => {
  const raw = { v: 1, xfader: 9, master: 'loud', decks: {
    a: { file: 7, pos: -5, rate: 5, tempoRange: 0.3, keylock: 'yes', gain: 99, eq: { low: 'x', mid: 50, high: null }, kill: { low: 1 }, filter: NaN, fx: -2, fxType: 'x'.repeat(100), vol: 1e9,
         loop: { inT: 30, outT: 10, on: true } },
    b: 'nope', e: { file: 'x.mp3' }, c: { file: 'c.mp3', rate: 1.2, tempoRange: 0.16 } } };
  const s = DS.sanitize(raw);
  assert.deepEqual(Object.keys(s.decks), ['a', 'c']);           // b is not an object, e is not a deck id
  const a = s.decks.a;
  assert.equal(a.file, null); assert.equal(a.pos, 0); assert.equal(a.tempoRange, 0.25); assert.equal(a.rate, 1.25);
  assert.equal(a.keylock, false); assert.equal(a.gain, 12); assert.deepEqual(a.eq, { low: 0, mid: 12, high: 0 });
  assert.deepEqual(a.kill, { low: false, mid: false, high: false });
  assert.equal(a.filter, 0); assert.equal(a.fx, 0); assert.equal(a.fxType, null); assert.equal(a.vol, 12);
  assert.deepEqual(a.loop, { inT: null, outT: null, on: false });   // out before in is no loop
  assert.equal(s.xfader, 1); assert.equal(s.master, null);
  assert.equal(s.decks.c.tempoRange, 0.25);                       // a save from before the wider default starts on ±25%
  assert.equal(s.decks.c.rate, 1.2);                               // clamped to the deck's own tempo range
});

test('an old or missing field falls back to a default: key lock defaults on', () => {
  const s = DS.sanitize({ v: 1, decks: { a: { file: 'x.mp3' } } });
  assert.equal(s.decks.a.keylock, true); assert.equal(s.decks.a.rate, 1); assert.equal(s.decks.a.vol, 0);
});

test('save skips the write when nothing changed', () => {
  const st = mem(); let writes = 0; const o = { getItem: st.getItem, removeItem: st.removeItem, setItem: (k, v) => { writes++; st.setItem(k, v); } };
  const store = DS.createStore(o);
  assert.equal(store.save(good()), true); assert.equal(store.save(good()), false);
  const g = good(); g.decks.a.pos = 43;
  assert.equal(store.save(g), true); assert.equal(writes, 2);
});

test('the tempo range defaults to ±25%; a range chosen since the change is kept, older saves move to the default', () => {
  assert.equal(DS.sanitize({ v: 1, decks: { a: { file: 'x.mp3' } } }).decks.a.tempoRange, 0.25);
  assert.equal(DS.sanitize({ v: 1, decks: { a: { tempoRange: 0.08, tempoRangeV: 2 } } }).decks.a.tempoRange, 0.08);
  assert.equal(DS.sanitize({ v: 1, decks: { a: { tempoRange: 0.5, tempoRangeV: 2, rate: 1.4 } } }).decks.a.rate, 1.4);
  assert.equal(DS.sanitize({ v: 1, decks: { a: { tempoRange: 0.16 } } }).decks.a.tempoRange, 0.25);
  assert.equal(DS.sanitize({ v: 1, decks: { a: { tempoRange: 0.16, tempoRangeV: 2, rate: 1.3 } } }).decks.a.rate, 1.16);
});
