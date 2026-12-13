// Checks the MIDI presets against the mapping engine. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { createControls } = require('../code/app/dj_controls.js');
const presets = require('../code/app/midi_presets.js');

const ID = 'korg-nanokontrol-studio';
function memStorage() { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; }

test('korg preset: keys are unique CC numbers on channel 1, with a mode for each', () => {
  const list = presets.mappingsFor(ID);
  assert.ok(list.length > 30, 'preset is unexpectedly small');
  const keys = list.map(m => m.key);
  assert.equal(new Set(keys).size, keys.length, 'two mappings share an input key');
  for (const m of list) {
    const [, kind, ch, num] = m.key.split(':');
    assert.equal(kind, 'cc');
    assert.equal(ch, '1');
    assert.ok(Number.isInteger(Number(num)) && Number(num) >= 0 && Number(num) <= 127, 'CC out of range: ' + m.key);
    assert.ok(m.mode === 'absolute' || m.mode === 'button', 'bad mode for ' + m.control);
    assert.ok(m.control && m.label, 'missing control or label');
  }
});

test('korg preset: a fader drives its range control, and a button press and release drive play', () => {
  const C = createControls({ storage: memStorage() });
  const st = { vol: 0, play: 0, released: 0 };
  C.define({ id: 'deck.a.vol', kind: 'range', min: 0, max: 1, def: 0, get: () => st.vol, set: v => { st.vol = v; } });
  C.define({ id: 'deck.a.play', kind: 'button', press: () => st.play++, release: () => st.released++ });
  C.setMappings(presets.mappingsFor(ID));
  C.input('midi:cc:1:0', 0.05, { kind: 'abs' });            // soft takeover accepts a move close to the current value
  assert.ok(Math.abs(st.vol - 0.05) < 1e-9, 'fader did not move the volume');
  C.input('midi:cc:1:41', 127 / 127, { kind: 'abs' });       // PLAY pressed
  C.input('midi:cc:1:41', 0, { kind: 'abs' });               // PLAY released
  assert.equal(st.play, 1);
  assert.equal(st.released, 1);
});

test('presets: unknown id gives an empty list, and lists are copies', () => {
  assert.deepEqual(presets.mappingsFor('nope'), []);
  const a = presets.mappingsFor(ID);
  a[0].control = 'changed';
  assert.notEqual(presets.mappingsFor(ID)[0].control, 'changed');
  assert.deepEqual(presets.list().map(p => p.id), [ID]);
});
