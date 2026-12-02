// Unit tests for the perceptual tonal radar scaling. Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const T = require('../code/app/tonal_scale.js');

test('pink reference shares add up to 100% and follow octave width', () => {
  const sum = T.BANDS.reduce((s, b) => s + T.PINK[b], 0);
  assert.ok(Math.abs(sum - 100) < 1e-9);
  assert.ok(T.PINK.bass > T.PINK.low_mid); // 2.06 octaves vs 1
});

test('a pink-noise spectrum lands on the middle ring in every band', () => {
  for (const r of T.scale(T.PINK)) { assert.ok(Math.abs(r.db) < 0.1); assert.ok(Math.abs(r.radius - 50) < 0.5); }
});

test('highs read much higher than on a linear % scale, and stay ordered', () => {
  const tonal = { sub: 8, bass: 55, low_mid: 18, mid: 14, upper_mid: 4.5, air: 0.5 };
  const s = T.scale(tonal);
  const air = s[5], bass = s[1];
  assert.ok(air.radius / bass.radius > 0.5 / 55 * 10); // linear ratio is ~1:110, perceptual is within ~1:2
  assert.ok(bass.radius > air.radius);
});

test('silence and bad input are clamped and finite', () => {
  for (const r of [...T.scale(null), ...T.scale({ air: 100 })]) { assert.ok(r.radius >= 0 && r.radius <= 100 && Number.isFinite(r.db)); }
});
