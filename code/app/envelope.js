/* Waveform envelope builder for the DJ Desk: min / max / mean-square per bin, plus coarser levels (each halves the previous)
   so any zoom can draw from a few bins per pixel. It runs in envelope_worker.js, so decoding a long track never blocks the
   audio or the controls, and in Node for tests. `chs` is an array of Float32Array channels of equal length. */
(function (root) {
  'use strict';
  const ENV_BIN = 64;   // samples per finest bin (about 1.5 ms at 44.1 kHz)

  // yieldFn (optional) is awaited about every 16k bins so a build on the main thread stays responsive
  async function build(chs, bin, yieldFn) {
    const step = bin || ENV_BIN;
    const n = chs.length ? chs[0].length : 0;
    const bins = Math.max(1, Math.ceil(n / step));
    const mx = new Float32Array(bins), mn = new Float32Array(bins), ms = new Float32Array(bins);
    let top = 1e-9;
    for (let b = 0; b < bins; b++) {
      const s0 = b * step, s1 = Math.min(n, s0 + step);
      let hi = -1, lo = 1, sq = 0;
      for (let c = 0; c < chs.length; c++) {
        const d = chs[c];
        for (let i = s0; i < s1; i++) { const v = d[i]; if (v > hi) hi = v; if (v < lo) lo = v; sq += v * v; }
      }
      const cnt = Math.max(1, (s1 - s0) * chs.length);
      if (s1 <= s0) { hi = 0; lo = 0; }
      mx[b] = hi; mn[b] = lo; ms[b] = sq / cnt;
      if (hi > top) top = hi; if (-lo > top) top = -lo;
      if (yieldFn && (b & 0x3fff) === 0x3fff) await yieldFn();
    }
    for (let b = 0; b < bins; b++) { mx[b] /= top; mn[b] /= top; ms[b] /= top * top; }
    const levels = [{ mx, mn, ms }];
    while (levels[levels.length - 1].mx.length > 256) {
      const p = levels[levels.length - 1], m = Math.ceil(p.mx.length / 2);
      const L = { mx: new Float32Array(m), mn: new Float32Array(m), ms: new Float32Array(m) };
      for (let i = 0; i < m; i++) {
        const a = 2 * i, c = Math.min(p.mx.length - 1, a + 1);
        L.mx[i] = Math.max(p.mx[a], p.mx[c]); L.mn[i] = Math.min(p.mn[a], p.mn[c]); L.ms[i] = (p.ms[a] + p.ms[c]) / 2;
      }
      levels.push(L);
    }
    return { levels, bins };
  }

  const api = { ENV_BIN, build };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.EnvelopeBuild = api;
})(typeof window !== 'undefined' ? window : globalThis);
