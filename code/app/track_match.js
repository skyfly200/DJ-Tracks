/* Best-next-track scoring for the DJ Desk's Autofill button (and anything else that wants a "what mixes with this" ranking).
   Pure logic, no DOM and no audio: works in the browser (window.TrackMatch) and in Node (module.exports) so it can be unit tested.

   A track is a library row: { file, bpm, camelot ('8A'), key ('A minor'), loudness (dB), tonal ({sub, bass, ...} in %) }.
   Each part scores 0..1, then they are blended with weights (WEIGHTS). A part the tracks have no data for is left out and the
   remaining weights are renormalised, so a track with no key still ranks on tempo and energy instead of scoring zero.

     key    0.35  Camelot wheel: same key 1, relative major/minor .9, one step round the wheel .85, two steps .5, ...
     bpm    0.35  closeness of the tempos after folding half and double time; beyond MAX_BPM_GAP (10 %) scores 0
     energy 0.20  how well the loudness-based energy fits the wanted energy (default: the reference's, or a touch above)
     tonal  0.10  similarity of the tonal-balance shape (bass / mids / highs), so the two blend instead of clashing

   Callers can pass opts.bonus(track) (added to the blended score, e.g. a theme's vibe fit) and opts.weights to re-weight. */
(function (root) {
  const WEIGHTS = { key: 0.35, bpm: 0.35, energy: 0.20, tonal: 0.10 };
  const MAX_BPM_GAP = 0.10;
  const HALF_DOUBLE_PENALTY = 0.85;   // a half or double time match is a little less seamless than the same tempo
  const LOUD_QUIET = -38, LOUD_HOT = -12;   // rms dB mapped to energy 0 and 1

  const clamp01 = x => Math.max(0, Math.min(1, x));

  // '8A' -> { n: 8, l: 'A' }, or null
  function parseCamelot(c) {
    const m = /^(\d{1,2})([AB])$/i.exec(String(c || '').trim());
    if (!m) return null;
    const n = +m[1];
    return n >= 1 && n <= 12 ? { n, l: m[2].toUpperCase() } : null;
  }

  // harmonic compatibility of two Camelot codes, 0..1; null if either is unknown
  function keyScore(a, b) {
    const x = parseCamelot(a), y = parseCamelot(b);
    if (!x || !y) return null;
    const d = Math.min((x.n - y.n + 12) % 12, (y.n - x.n + 12) % 12);
    if (x.l === y.l) return [1, 0.85, 0.5, 0.2, 0.05][d] || 0;
    return [0.9, 0.4, 0.1][d] || 0;
  }

  // tempo closeness 0..1 with half and double time folded in; also says which fold won
  function bpmScore(a, b) {
    if (!(a > 0) || !(b > 0)) return null;
    let best = { score: 0, fold: 1, gap: Infinity };
    for (const fold of [1, 2, 0.5]) {
      const gap = Math.abs(b * fold / a - 1);
      const score = clamp01(1 - gap / MAX_BPM_GAP) * (fold === 1 ? 1 : HALF_DOUBLE_PENALTY);
      if (score > best.score || (best.gap === Infinity)) best = { score, fold, gap };
    }
    return best;
  }

  // 0..1 energy from the library's rms loudness in dB; null if unknown
  function energyOf(t) {
    if (!t || t.loudness == null || isNaN(t.loudness)) return null;
    return clamp01((t.loudness - LOUD_QUIET) / (LOUD_HOT - LOUD_QUIET));
  }

  // 0..1 energy fit: full marks at the wanted energy, falling to 0 at 0.5 away
  function energyScore(e, want) {
    return e == null || want == null ? null : clamp01(1 - Math.abs(e - want) / 0.5);
  }

  const BANDS = ['sub', 'bass', 'low_mid', 'mid', 'upper_mid', 'air'];
  // cosine similarity of the tonal-balance vectors, stretched so ordinary music (all bass heavy, ~0.9) does not all look alike
  function tonalScore(a, b) {
    if (!a || !b) return null;
    const va = BANDS.map(k => +a[k] || 0), vb = BANDS.map(k => +b[k] || 0);
    const dot = va.reduce((s, x, i) => s + x * vb[i], 0);
    const na = Math.hypot(...va), nb = Math.hypot(...vb);
    if (!na || !nb) return null;
    return clamp01((dot / (na * nb) - 0.8) / 0.2);
  }

  // score one candidate against a reference; returns { score 0..1, parts, why }
  function score(ref, cand, opts) {
    const o = opts || {};
    const W = Object.assign({}, WEIGHTS, o.weights);
    const refBpm = o.refBpm != null ? o.refBpm : ref.bpm;
    const bs = bpmScore(refBpm, cand.bpm);
    const wantE = o.wantEnergy != null ? o.wantEnergy : (energyOf(ref) == null ? null : clamp01(energyOf(ref) + (o.lift == null ? 0.05 : o.lift)));
    const parts = {
      key: keyScore(ref.camelot, cand.camelot),
      bpm: bs ? bs.score : null,
      energy: energyScore(energyOf(cand), wantE),
      tonal: tonalScore(ref.tonal, cand.tonal),
    };
    let sum = 0, wsum = 0;
    for (const k of Object.keys(parts)) if (parts[k] != null && W[k] > 0) { sum += parts[k] * W[k]; wsum += W[k]; }
    let s = wsum ? sum / wsum : 0;
    const bonus = o.bonus ? +o.bonus(cand) || 0 : 0;
    s = clamp01(s + bonus);
    return { score: s, parts, fold: bs ? bs.fold : null, bpmGap: bs ? bs.gap : null, why: explain(ref, cand, parts, bs, wantE) };
  }

  // one short line saying why a track fits
  function explain(ref, cand, parts, bs, wantE) {
    const bits = [];
    if (parts.key != null) {
      const k = parts.key;
      bits.push(cand.camelot + (k >= 1 ? ' same key' : k >= 0.9 ? ' relative key' : k >= 0.85 ? ' next on the wheel' : k >= 0.5 ? ' two steps round' : ' key clash'));
    }
    if (bs) {
      const f = bs.fold === 2 ? ' half time' : bs.fold === 0.5 ? ' double time' : '';
      bits.push(Math.round(cand.bpm) + ' BPM' + f + (bs.gap < 0.005 && !f ? ' (match)' : bs.gap < 0.005 ? '' : ' (' + (bs.gap * 100).toFixed(1) + '% off)'));
    }
    const e = energyOf(cand);
    if (e != null && wantE != null) {
      const d = e - wantE;
      bits.push(Math.abs(d) < 0.1 ? 'energy holds' : d > 0 ? 'energy up' : 'energy down');
    }
    return bits.join(' · ');
  }

  // rank candidates best first. opts.exclude: Set of files to skip. The reference itself is always skipped.
  function rank(ref, candidates, opts) {
    const o = opts || {};
    const skip = o.exclude || new Set();
    const out = [];
    for (const c of candidates || []) {
      if (!c || c.file === ref.file || skip.has(c.file)) continue;
      const r = score(ref, c, o);
      out.push(Object.assign({ track: c }, r));
    }
    // best score first; ties go to the closer tempo, then the file name so the pick is stable
    out.sort((a, b) => b.score - a.score || (a.bpmGap == null ? 1 : a.bpmGap) - (b.bpmGap == null ? 1 : b.bpmGap) ||
      String(a.track.file).localeCompare(String(b.track.file)));
    return out;
  }

  function pick(ref, candidates, opts) { return rank(ref, candidates, opts)[0] || null; }

  // one random candidate (uniform). opts.exclude: Set of files to skip; opts.rng: () => [0,1) for tests.
  function random(candidates, opts) {
    const o = opts || {}, skip = o.exclude || new Set(), rng = o.rng || Math.random;
    const pool = (candidates || []).filter(c => c && !skip.has(c.file));
    return pool.length ? pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))] : null;
  }

  // Tracks already used in this show (loaded onto a deck). Auto and Random skip them so a track never comes round again
  // until the show is reset. storage is localStorage-like (optional); key names the saved list.
  function createUsed(storage, key) {
    const set = new Set();
    try { const v = storage && JSON.parse(storage.getItem(key) || '[]'); if (Array.isArray(v)) v.forEach(f => set.add(f)); } catch (e) {}
    const save = () => { try { if (storage) storage.setItem(key, JSON.stringify([...set])); } catch (e) {} };
    return {
      add(file) { if (file && !set.has(file)) { set.add(file); save(); } },
      has: file => set.has(file),
      files: () => new Set(set),
      size: () => set.size,
      reset() { set.clear(); save(); },
    };
  }

  const api = { createUsed, WEIGHTS, MAX_BPM_GAP, parseCamelot, keyScore, bpmScore, energyOf, energyScore, tonalScore, score, rank, pick, random };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TrackMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
