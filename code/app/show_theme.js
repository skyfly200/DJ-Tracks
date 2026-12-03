/* Show theme: nudges the "Next track" ranking toward the vibe of the event.

   The normal match score says how well a track follows the current one. A show theme adds a second question, "does this
   track belong in this part of the night?", answered from four things already in the library data:
     energy      mean section energy (or loudness when sections are missing), 0..1
     tempo       BPM against the vibe's range, falling off over 12 BPM outside it
     brightness  high bands (upper mid + air) against low bands (sub + bass), 0..1, dark to bright
     genre       the track's family against the vibe's favoured families
   fit = weighted mean of those parts (missing parts are skipped). The final score is
   (1 - strength) * match + strength * fit, so strength 0 or theme "none" leaves the ranking exactly as it was.

   Pure functions, no DOM, so it is tested in tests/show_theme.test.js. apply() takes any rows of { t, total } and
   is the one place that mixes the theme in, so other features (such as autofill) can reuse it. */
(function (global) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const FALLOFF_BPM = 12;

  const THEMES = [
    { id: 'none', label: 'No theme', hint: 'Rank by match only.' },
    { id: 'warmup', label: 'Warm-up', hint: 'Early in the night: easy tempo, relaxed energy, warm sound.',
      bpm: [95, 122], energy: 0.3, brightness: 0.35,
      families: ['Downtempo & Ambient', 'Disco & Nu-disco', 'House', 'R&B & Soul', 'Jazz', 'Hip-Hop', 'Folk & World'],
      weights: { energy: 3, tempo: 3, brightness: 1, genre: 2 } },
    { id: 'peak', label: 'Peak time', hint: 'The big moment: fast, loud, bright and driving.',
      bpm: [124, 140], energy: 0.9, brightness: 0.7,
      families: ['House', 'Techno & Trance', 'Dubstep & Bass', 'Electronic (other)', 'Pop'],
      weights: { energy: 3, tempo: 3, brightness: 2, genre: 2 } },
    { id: 'afterhours', label: 'After hours', hint: 'Late and dark: steady mid tempo, hypnotic, less bright.',
      bpm: [112, 128], energy: 0.5, brightness: 0.2,
      families: ['Techno & Trance', 'House', 'Downtempo & Ambient', 'Electronic (other)'],
      weights: { energy: 2, tempo: 2, brightness: 3, genre: 2 } },
    { id: 'custom', label: 'Custom', hint: 'Set the tempo range, energy, brightness and genres yourself.',
      bpm: [100, 135], energy: 0.6, brightness: 0.5, families: [],
      weights: { energy: 2, tempo: 2, brightness: 2, genre: 2 } },
  ];
  const THEME_IDS = THEMES.map(t => t.id);
  const DEFAULT_STRENGTH = 0.5;

  function meanEnergy(t) {
    if (!t.sections || !t.sections.length) return null;
    let sum = 0, tot = 0;
    t.sections.forEach(x => { const d = x.end - x.start; sum += x.energy * d; tot += d; });
    return tot ? clamp(sum / tot / 1.5, 0, 1) : null;
  }
  /* 0..1: section energy when known, else loudness (LUFS-ish, -20 quiet .. -6 loud) */
  function energyOf(t) {
    const e = meanEnergy(t);
    if (e != null) return e;
    return typeof t.loudness === 'number' ? clamp((t.loudness + 20) / 14, 0, 1) : null;
  }
  /* 0..1, dark to bright: dB of the highs over the lows, -25 dB (dark) to 0 dB (bright) */
  function brightnessOf(t) {
    const b = t.tonal;
    if (!b) return null;
    const hi = (+b.upper_mid || 0) + (+b.air || 0), lo = (+b.sub || 0) + (+b.bass || 0);
    if (!hi && !lo) return null;
    return clamp((10 * Math.log10((hi + 0.01) / (lo + 0.01)) + 25) / 25, 0, 1);
  }
  const closeness = (v, target, span) => clamp(1 - Math.abs(v - target) / span, 0, 1);

  /* resolve a theme id (or object) plus custom settings into a full theme, or null for "no theme" */
  function resolve(theme, custom) {
    if (theme && typeof theme === 'object' && theme.weights) return theme.id === 'none' ? null : theme; // already resolved
    const id = typeof theme === 'string' ? theme : theme && theme.id;
    const base = THEMES.find(t => t.id === id);
    if (!base || base.id === 'none') return null;
    return base.id === 'custom' && custom ? Object.assign({}, base, custom) : base;
  }

  /* fit of one track to a resolved theme: { score: 0..1 | null, parts: { energy, tempo, brightness, genre } } */
  function fit(t, theme) {
    const th = resolve(theme);
    if (!th) return { score: null, parts: {} };
    const parts = {};
    const e = energyOf(t), br = brightnessOf(t);
    if (e != null) parts.energy = closeness(e, th.energy, 0.6);
    if (br != null) parts.brightness = closeness(br, th.brightness, 0.6);
    if (typeof t.bpm === 'number' && t.bpm > 0) {
      const [lo, hi] = th.bpm;
      parts.tempo = t.bpm < lo ? clamp(1 - (lo - t.bpm) / FALLOFF_BPM, 0, 1) : t.bpm > hi ? clamp(1 - (t.bpm - hi) / FALLOFF_BPM, 0, 1) : 1;
    }
    if (th.families && th.families.length && t.family && t.family !== 'Unclassified') parts.genre = th.families.includes(t.family) ? 1 : 0.15;
    let sum = 0, wt = 0;
    for (const k of Object.keys(parts)) { const w = th.weights[k] || 0; sum += w * parts[k]; wt += w; }
    return { score: wt ? sum / wt : null, parts };
  }

  /* blend one match total with the theme fit; tracks the theme knows nothing about keep their plain match */
  function blend(total, fitScore, strength) {
    if (fitScore == null) return total;
    const k = clamp(strength == null ? DEFAULT_STRENGTH : strength, 0, 1);
    return total * (1 - k) + fitScore * k;
  }

  /* rows: [{ t, total, ... }] -> new rows sorted best first, each with themed `total`, plain `match` and `fit`.
     With no theme the rows come back untouched (same order, same totals). */
  function apply(rows, theme, opts) {
    const th = resolve(theme, opts && opts.custom);
    if (!th) return rows.slice();
    const strength = opts && opts.strength;
    return rows.map(r => {
      const f = fit(r.t, th);
      return Object.assign({}, r, { match: r.total, fit: f.score, fitParts: f.parts, total: blend(r.total, f.score, strength) });
    }).sort((a, b) => b.total - a.total);
  }

  const api = { THEMES, THEME_IDS, DEFAULT_STRENGTH, energyOf, brightnessOf, resolve, fit, blend, apply };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') global.ShowTheme = api;
})(typeof window !== 'undefined' ? window : globalThis);
