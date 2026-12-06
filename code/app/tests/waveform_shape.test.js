const test = require('node:test');
const assert = require('node:assert');
const WS = require('../waveform_shape.js');

// envelope with 1024 finest bins: first half loud (peak 1, rms^2 .25), second half quiet (peak .2, rms^2 .01), then coarser levels
function env() {
  const n = 1024, mk = () => ({ mx: new Float32Array(n), mn: new Float32Array(n), ms: new Float32Array(n) });
  const L0 = mk();
  for (let i = 0; i < n; i++) { const loud = i < n / 2; L0.mx[i] = loud ? 1 : 0.2; L0.mn[i] = loud ? -1 : -0.2; L0.ms[i] = loud ? 0.25 : 0.01; }
  const levels = [L0];
  while (levels[levels.length - 1].mx.length > 256) {
    const p = levels[levels.length - 1], m = p.mx.length / 2, L = { mx: new Float32Array(m), mn: new Float32Array(m), ms: new Float32Array(m) };
    for (let i = 0; i < m; i++) { L.mx[i] = Math.max(p.mx[2 * i], p.mx[2 * i + 1]); L.mn[i] = Math.min(p.mn[2 * i], p.mn[2 * i + 1]); L.ms[i] = (p.ms[2 * i] + p.ms[2 * i + 1]) / 2; }
    levels.push(L);
  }
  return { levels, bins: n };
}

test('envelope columns are mirrored, with the RMS body inside the peaks', () => {
  const c = WS.columnsFromEnvelope(env(), 0, 1, 100);
  for (let x = 0; x < 100; x++) {
    assert.ok(c.has[x]);
    assert.ok(c.hi[x] >= 0 && c.lo[x] <= 0);
    assert.ok(c.rms[x] <= c.hi[x] + 1e-6 && c.rms[x] <= -c.lo[x] + 1e-6);
  }
  assert.ok(c.hi[10] > c.hi[90] * 2, 'loud half is taller than the quiet half');
  assert.ok(c.rms[10] < c.hi[10], 'RMS body stays inside the peak outline');
});

test('zoomed slice shows only its part of the track; outside the track has no data', () => {
  const c = WS.columnsFromEnvelope(env(), 0.5, 1, 50);
  assert.ok(c.hi[0] < 0.4);
  const p = WS.columnsFromPeaks([0.5, 0.5, 0.5, 0.5], -0.5, 0.5, 10);
  assert.strictEqual(p.has[0], 0);
  assert.strictEqual(p.has[9], 1);
});

test('peak fallback is symmetric with a body inside', () => {
  const p = WS.columnsFromPeaks([0.2, 0.8, 0.4, 1], 0, 1, 20);
  for (let x = 0; x < 20; x++) { assert.strictEqual(p.hi[x], -p.lo[x]); assert.ok(p.rms[x] < p.hi[x]); }
});

test('smoothing keeps peaks and never exceeds the raw maximum', () => {
  const s = WS.smooth(new Float32Array([0, 0, 1, 0, 0]));
  assert.ok(s[2] >= 0.85 && s[2] <= 1);
  assert.ok(s[1] > 0 && s[1] < s[2]);
});
