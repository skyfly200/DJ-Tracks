/* Waveform drawing data for the DJ Desk: turns the decoded min/max/RMS envelope (or the coarse precomputed peaks)
   into one peak + RMS pair per pixel column, ready to draw as a mirrored waveform.
   Pure logic, no DOM: works in the browser (window.WaveformShape) and in Node (module.exports) so it can be unit tested. */
(function (root) {
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // Display curve. Loud masters hit full scale in almost every bin, which draws as a solid block, so the peaks get a gentle
  // curve and the RMS (typically a quarter of the peak) a square root; that keeps the body inside the peaks and visibly moving.
  const peakCurve = v => Math.pow(clamp(v, 0, 1), 0.85);
  const rmsCurve = v => Math.min(1, Math.sqrt(clamp(v, 0, 1)));

  // envelope: { levels: [{mx, mn, ms}], bins }; f0..f1 are fractions of the track; returns Float32Arrays hi (>=0), lo (<=0), rms (>=0)
  // already on the display curve (values -1..1). Columns with no data (before/after the track) have has[x] = 0.
  function columnsFromEnvelope(env, f0, f1, cols) {
    const hi = new Float32Array(cols), lo = new Float32Array(cols), rms = new Float32Array(cols), has = new Uint8Array(cols);
    const binsPerCol = (f1 - f0) * env.bins / cols;
    const li = clamp(Math.floor(Math.log2(Math.max(1, binsPerCol))), 0, env.levels.length - 1);
    const L = env.levels[li], nb = L.mx.length, scale = env.bins / (1 << li);
    for (let x = 0; x < cols; x++) {
      const a = Math.floor((f0 + x / cols * (f1 - f0)) * scale);
      const b = Math.max(a + 1, Math.ceil((f0 + (x + 1) / cols * (f1 - f0)) * scale));
      let h = 0, l = 0, sq = 0, cnt = 0;
      for (let i = Math.max(0, a); i < Math.min(nb, b); i++) { if (L.mx[i] > h) h = L.mx[i]; if (L.mn[i] < l) l = L.mn[i]; sq += L.ms[i]; cnt++; }
      if (!cnt) continue;
      has[x] = 1;
      hi[x] = peakCurve(h); lo[x] = -peakCurve(-l); rms[x] = Math.min(rmsCurve(Math.sqrt(sq / cnt)), hi[x], -lo[x]);
    }
    return { hi, lo, rms, has };
  }

  // fallback: coarse symmetric peaks (0..1), interpolated; the body is drawn at a fixed share of the peak
  function columnsFromPeaks(peaks, f0, f1, cols) {
    const n = peaks.length, hi = new Float32Array(cols), lo = new Float32Array(cols), rms = new Float32Array(cols), has = new Uint8Array(cols);
    for (let x = 0; x < cols; x++) {
      const f = f0 + (x + 0.5) / cols * (f1 - f0);
      if (f < 0 || f > 1) continue;
      const k = clamp(f * n - 0.5, 0, n - 1), i = Math.floor(k), t = k - i;
      const p = peakCurve(peaks[i] * (1 - t) + peaks[Math.min(n - 1, i + 1)] * t);
      has[x] = 1; hi[x] = p; lo[x] = -p; rms[x] = p * 0.6;
    }
    return { hi, lo, rms, has };
  }

  // smooth short gaps in a column series so a 1-pixel spike doesn't make the outline jagged (3-tap, keeps peaks: max of raw and blur)
  function smooth(arr) {
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const a = arr[Math.max(0, i - 1)], b = arr[i], c = arr[Math.min(arr.length - 1, i + 1)];
      out[i] = Math.max(b * 0.85, (a + 2 * b + c) / 4);
    }
    return out;
  }

  const api = { columnsFromEnvelope, columnsFromPeaks, smooth, peakCurve, rmsCurve };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.WaveformShape = api;
})(typeof window !== 'undefined' ? window : globalThis);
