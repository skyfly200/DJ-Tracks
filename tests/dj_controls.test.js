// Unit tests for the control registry and mapping engine. Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const { createControls, decodeRelative } = require('../code/app/dj_controls.js');

function memStorage() { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; }

function rig() {
  const C = createControls({ storage: memStorage() });
  const st = { vol: 1, eq: 0, play: 0, released: 0, kill: false, jog: 0 };
  C.define({ id: 'deck.a.vol', kind: 'range', min: 0, max: 1.5, def: 1, get: () => st.vol, set: v => { st.vol = v; } });
  C.define({ id: 'deck.a.eq.low', kind: 'range', min: -12, max: 12, def: 0, get: () => st.eq, set: v => { st.eq = v; } });
  C.define({ id: 'deck.a.play', kind: 'button', press: () => st.play++, release: () => st.released++ });
  C.define({ id: 'deck.a.eq.low.kill', kind: 'toggle', get: () => st.kill, set: v => { st.kill = v; } });
  C.define({ id: 'deck.a.jog', kind: 'encoder', turn: d => { st.jog += d; } });
  C.define({ id: 'mixer.shift', kind: 'button' });
  return { C, st };
}

test('setNorm maps 0..1 onto the control range and clamps', () => {
  const { C, st } = rig();
  C.setNorm('deck.a.eq.low', 0.75);
  assert.strictEqual(st.eq, 6);
  C.set('deck.a.eq.low', 99);
  assert.strictEqual(st.eq, 12);
});

test('learn binds the next input to the picked control', () => {
  const { C, st } = rig();
  C.learn(true);
  C.pickLearnTarget('deck.a.play');
  C.input('midi:note:1:11', 0, { kind: 'btn' });   // a release does not bind
  assert.strictEqual(C.getMappings().length, 0);
  C.input('midi:note:1:11', 1, { kind: 'btn' });
  assert.strictEqual(C.getMappings().length, 1);
  assert.strictEqual(C.getMappings()[0].mode, 'button');
  assert.strictEqual(st.play, 0, 'the learning press itself does not fire');
  C.input('midi:note:1:11', 1, { kind: 'btn' });
  C.input('midi:note:1:11', 0, { kind: 'btn' });
  assert.deepStrictEqual([st.play, st.released], [1, 1]);
});

test('absolute mapping uses soft takeover', () => {
  const { C, st } = rig();
  C.addMapping({ key: 'midi:cc:1:7', control: 'deck.a.vol', inputKind: 'abs' });
  // software is at 1.0 (norm 0.667); the knob starts at 0 so it must not jump
  C.input('midi:cc:1:7', 0, { kind: 'abs' });
  assert.strictEqual(st.vol, 1);
  C.input('midi:cc:1:7', 0.5, { kind: 'abs' });
  assert.strictEqual(st.vol, 1);
  C.input('midi:cc:1:7', 0.7, { kind: 'abs' });  // crossed 0.667: picked up
  assert.ok(Math.abs(st.vol - 1.05) < 1e-9);
  C.input('midi:cc:1:7', 0.2, { kind: 'abs' });  // now follows freely
  assert.ok(Math.abs(st.vol - 0.3) < 1e-9);
});

test('takeover can be turned off, and invert flips the direction', () => {
  const { C, st } = rig();
  const m = C.addMapping({ key: 'midi:cc:1:8', control: 'deck.a.vol', inputKind: 'abs', takeover: false, invert: true });
  C.input('midi:cc:1:8', 1, { kind: 'abs' });
  assert.strictEqual(st.vol, 0);
  C.updateMapping(m.id, { invert: false });
  C.input('midi:cc:1:8', 1, { kind: 'abs' });
  assert.strictEqual(st.vol, 1.5);
});

test('relative encoders decode 7-bit styles', () => {
  assert.strictEqual(decodeRelative(1), 1);
  assert.strictEqual(decodeRelative(127), -1);
  assert.strictEqual(decodeRelative(65, 'offset64'), 1);
  assert.strictEqual(decodeRelative(63, 'offset64'), -1);
  assert.strictEqual(decodeRelative(66, 'signbit'), -2);
  const { C, st } = rig();
  C.addMapping({ key: 'midi:cc:1:20', control: 'deck.a.jog', inputKind: 'abs' });  // encoder control defaults to relative
  C.input('midi:cc:1:20', 3 / 127, { kind: 'abs', raw: 3 });
  C.input('midi:cc:1:20', 127 / 127, { kind: 'abs', raw: 127 });
  assert.strictEqual(st.jog, 2);
});

test('rel inputs (gestures) turn range controls in steps', () => {
  const { C, st } = rig();
  C.addMapping({ key: 'leap:right.grabTwist', control: 'deck.a.eq.low', inputKind: 'rel' });
  C.input('leap:right.grabTwist', 16, { kind: 'rel' });
  assert.ok(Math.abs(st.eq - 3) < 1e-9);   // 24 dB span / 128 steps * 16
});

test('shift layer picks the shifted mapping and release follows the press', () => {
  const { C, st } = rig();
  C.addMapping({ key: 'midi:note:1:40', control: 'mixer.shift', inputKind: 'btn' });
  C.addMapping({ key: 'midi:note:1:1', control: 'deck.a.play', inputKind: 'btn', shift: false });
  C.addMapping({ key: 'midi:note:1:1', control: 'deck.a.eq.low.kill', inputKind: 'btn', shift: true });
  C.input('midi:note:1:1', 1, { kind: 'btn' });
  assert.strictEqual(st.play, 1);
  C.input('midi:note:1:40', 1, { kind: 'btn' });
  assert.strictEqual(C.isShift(), true);
  C.input('midi:note:1:1', 0, { kind: 'btn' });   // release of the unshifted press still goes to play
  assert.strictEqual(st.released, 1);
  C.input('midi:note:1:1', 1, { kind: 'btn' });
  assert.strictEqual(st.kill, true);
  C.input('midi:note:1:40', 0, { kind: 'btn' });
  assert.strictEqual(C.isShift(), false);
});

test('toggle-hold mode is on only while held', () => {
  const { C, st } = rig();
  C.addMapping({ key: 'key:KeyK', control: 'deck.a.eq.low.kill', inputKind: 'btn', mode: 'toggle-hold' });
  C.input('key:KeyK', 1, { kind: 'btn' });
  assert.strictEqual(st.kill, true);
  C.input('key:KeyK', 0, { kind: 'btn' });
  assert.strictEqual(st.kill, false);
});

test('mappings persist through storage and one key binds one control per layer', () => {
  const storage = memStorage();
  const A = createControls({ storage });
  A.define({ id: 'x', kind: 'button' }); A.define({ id: 'y', kind: 'button' });
  A.addMapping({ key: 'k', control: 'x', inputKind: 'btn' });
  A.addMapping({ key: 'k', control: 'y', inputKind: 'btn' });
  assert.strictEqual(A.getMappings().length, 1);
  const B = createControls({ storage });
  assert.strictEqual(B.getMappings()[0].control, 'y');
});

test('a knob learned in step with the software value follows straight away', () => {
  const { C, st } = rig();
  C.set('deck.a.eq.low', 0);                       // norm 0.5
  C.learn(true);
  C.pickLearnTarget('deck.a.eq.low');
  C.input('midi:cc:1:7', 64 / 127, { kind: 'abs' });
  C.input('midi:cc:1:7', 70 / 127, { kind: 'abs' });
  assert.ok(st.eq > 1, 'moved with the knob');
});
