/* Perceptual scaling for the tonal balance radar charts.

   analyze_advanced.py stores each band as a share of raw spectral power. Music carries most of its power in the
   bass, and the bands are very different widths in Hz, so on a linear % scale the highs always look tiny even when
   they sound right. Hearing works in octaves and in dB, so the radar compares each band with pink noise instead:
   pink noise has equal power in every octave, which is how a "flat" mix sounds to the ear.

   band reference share = octaves in the band / octaves in all bands
   dB vs pink           = 10 * log10(band share / reference share)
   radar radius         = 50 + 2.5 * dB, clamped to 0..100  (pink noise sits on the middle ring, 10 dB = 25 points)

   A normal full-range track falls off about 4.5 dB per octave, steeper than pink's 3, so highs still read a little
   below the ring, but not 20x lower. */
(function (global) {
  const EDGES = { sub: [20, 60], bass: [60, 250], low_mid: [250, 500], mid: [500, 2000], upper_mid: [2000, 6000], air: [6000, 16000] };
  const BANDS = Object.keys(EDGES);
  const OCT = {};
  let total = 0;
  for (const b of BANDS) { OCT[b] = Math.log2(EDGES[b][1] / EDGES[b][0]); total += OCT[b]; }
  const PINK = {};
  for (const b of BANDS) PINK[b] = OCT[b] / total * 100; // % of energy for pink noise
  const MID = 50, PER_DB = 2.5, FLOOR_PCT = 0.01;

  const dbVsPink = (band, pct) => 10 * Math.log10(Math.max(+pct || 0, FLOOR_PCT) / PINK[band]);
  const radius = db => Math.max(0, Math.min(100, MID + PER_DB * db));
  /* tonal: {sub, bass, ...} in % of energy -> [{band, pct, db, radius}] in BANDS order */
  const scale = tonal => BANDS.map(b => {
    const pct = tonal ? +tonal[b] || 0 : 0;
    const db = dbVsPink(b, pct);
    return { band: b, pct, db: +db.toFixed(1), radius: +radius(db).toFixed(1) };
  });

  const api = { BANDS, EDGES, PINK, MID, PER_DB, dbVsPink, radius, scale };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') global.TonalScale = api;
})(typeof window !== 'undefined' ? window : globalThis);
