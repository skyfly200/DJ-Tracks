// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const S = require('../show_theme.js');

// bright = lots of highs, dark = lots of bass
const BRIGHT = { sub: 5, bass: 15, low_mid: 10, mid: 30, upper_mid: 25, air: 15 };
const DARK = { sub: 30, bass: 40, low_mid: 15, mid: 10, upper_mid: 4, air: 1 };
const sec = e => [{ start: 0, end: 100, energy: e }];
const T = (file, family, bpm, energy, tonal) => ({ file, family, bpm, sections: sec(energy * 1.5), tonal });

const chill = T('chill', 'Downtempo & Ambient', 100, 0.25, DARK);
const warm = T('warm', 'Disco & Nu-disco', 112, 0.4, DARK);
const dark = T('dark', 'Techno & Trance', 122, 0.5, DARK);
const peak = T('peak', 'Dubstep & Bass', 132, 0.95, BRIGHT);
const peakHouse = T('peakHouse', 'House', 128, 0.85, BRIGHT);
const LIB = [chill, warm, dark, peak, peakHouse];
// every track matches the base equally well, so only the theme can reorder them
const rowsOf = lib => lib.map(t => ({ t, total: 0.7 }));
const rank = (theme, opts) => S.apply(rowsOf(LIB), theme, opts).map(r => r.t.file);

test('no theme (or "none") leaves rows exactly as they were', () => {
  const rows = [{ t: peak, total: 0.9 }, { t: chill, total: 0.8 }, { t: warm, total: 0.1 }];
  assert.deepStrictEqual(S.apply(rows, null), rows);
  assert.deepStrictEqual(S.apply(rows, 'none'), rows);
  assert.deepStrictEqual(S.apply(rows, undefined), rows);
});

test('strength 0 keeps the plain match order and totals', () => {
  const rows = [{ t: peak, total: 0.9 }, { t: chill, total: 0.8 }];
  const out = S.apply(rows, 'warmup', { strength: 0 });
  assert.deepStrictEqual(out.map(r => r.t.file), ['peak', 'chill']);
  assert.deepStrictEqual(out.map(r => r.total), [0.9, 0.8]);
});

test('warm-up puts relaxed, slow, dark tracks first and the peak tracks last', () => {
  const r = rank('warmup');
  assert.deepStrictEqual(r.slice(0, 2).sort(), ['chill', 'warm']);
  assert.deepStrictEqual(r.slice(-2).sort(), ['peak', 'peakHouse']);
});

test('peak time puts loud, fast, bright tracks first and the chill track last', () => {
  const r = rank('peak');
  assert.deepStrictEqual(r.slice(0, 2).sort(), ['peak', 'peakHouse']);
  assert.strictEqual(r[r.length - 1], 'chill');
});

test('after hours prefers the dark mid-tempo techno track over the bright peak ones', () => {
  const r = rank('afterhours');
  assert.strictEqual(r[0], 'dark');
  assert.ok(r.indexOf('dark') < r.indexOf('peak') && r.indexOf('dark') < r.indexOf('peakHouse'));
});

test('the three vibes give three different winners', () => {
  const winners = ['warmup', 'peak', 'afterhours'].map(v => rank(v)[0]);
  assert.strictEqual(new Set(winners).size, 3);
});

test('a strong match still beats a weak one at low strength, a theme beats match at high strength', () => {
  const rows = [{ t: chill, total: 0.95 }, { t: peak, total: 0.6 }];
  assert.strictEqual(S.apply(rows, 'peak', { strength: 0.1 })[0].t.file, 'chill');
  assert.strictEqual(S.apply(rows, 'peak', { strength: 0.9 })[0].t.file, 'peak');
});

test('custom theme follows the user settings', () => {
  const custom = { bpm: [95, 105], energy: 0.25, brightness: 0.2, families: ['Downtempo & Ambient'] };
  assert.strictEqual(rank('custom', { custom })[0], 'chill');
  const fast = { bpm: [130, 140], energy: 0.95, brightness: 0.75, families: ['Dubstep & Bass'] };
  assert.strictEqual(rank('custom', { custom: fast })[0], 'peak');
});

test('tempo falls off outside the range and genre counts when families are set', () => {
  const th = S.resolve('warmup');
  assert.strictEqual(S.fit({ bpm: 110 }, th).parts.tempo, 1);
  assert.ok(S.fit({ bpm: 128 }, th).parts.tempo < 1);
  assert.strictEqual(S.fit({ bpm: 160 }, th).parts.tempo, 0);
  assert.ok(S.fit({ family: 'Jazz' }, th).parts.genre > S.fit({ family: 'Dubstep & Bass' }, th).parts.genre);
  assert.strictEqual(S.fit({ family: 'Unclassified' }, th).parts.genre, undefined);
});

test('tracks with no usable data keep their plain match and never crash', () => {
  const out = S.apply([{ t: {}, total: 0.42 }], 'peak');
  assert.strictEqual(out[0].total, 0.42);
  assert.strictEqual(out[0].fit, null);
});

test('energy falls back to loudness and brightness separates dark from bright', () => {
  assert.ok(S.energyOf({ loudness: -7 }) > S.energyOf({ loudness: -18 }));
  assert.strictEqual(S.energyOf({}), null);
  assert.ok(S.brightnessOf({ tonal: BRIGHT }) > S.brightnessOf({ tonal: DARK }));
  assert.strictEqual(S.brightnessOf({}), null);
});
