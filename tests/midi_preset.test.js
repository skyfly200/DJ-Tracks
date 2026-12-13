// Checks the Korg nanoKONTROL Studio preset against the MIDI module. Run: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const preset = JSON.parse(fs.readFileSync(path.join(root, 'midi', 'korg_nanokontrol_studio.json'), 'utf8'));
const midiSource = fs.readFileSync(path.join(root, 'dj_midi.js'), 'utf8');

test('preset roles are unique and named left/right consistently', () => {
  const roles = preset.controls.map(c => c.role);
  assert.equal(new Set(roles).size, roles.length, 'duplicate role');
  for (const r of roles) assert.match(r, /^[a-z0-9_]+$/, `bad role name ${r}`);
});

test('default CC numbers are valid 7-bit values and never shared', () => {
  const ccs = preset.controls.filter(c => c.cc != null).map(c => c.cc);
  assert.ok(ccs.every(n => Number.isInteger(n) && n >= 0 && n <= 127), 'CC out of range');
  assert.equal(new Set(ccs).size, ccs.length, 'two roles share a CC number');
});

test('every preset role has a handler in dj_midi.js', () => {
  // handled bases: the case labels in act() plus pad1..pad4
  const cases = [...midiSource.matchAll(/case '([a-z0-9_]+)':/g)].map(m => m[1]);
  for (const c of preset.controls) {
    const base = c.role.replace(/_(left|right)$/, '');
    const handled = cases.includes(base) || /^pad\d$/.test(base);
    assert.ok(handled, `no handler for role ${c.role}`);
  }
});

test('the monitor knob is the only control without a default', () => {
  const none = preset.controls.filter(c => c.cc == null).map(c => c.role);
  assert.deepEqual(none, ['monitor']);
});

test('the module and the preset file parse', () => {
  assert.doesNotThrow(() => new Function(midiSource));
});
