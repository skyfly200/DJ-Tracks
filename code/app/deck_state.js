/* Deck state: what the DJ Desk keeps in localStorage so a page refresh puts the decks back as they were.

   Saved: per deck the loaded track (library file name), the playhead position, tempo fader and range, key lock, EQ, band kills,
   channel gain, filter, FX type and amount, channel fader and the loop points. Desk wide: crossfader and master fader.
   Not saved: playing or paused (a refresh never starts audio), the audio context, stems, sync/auto-sync, cue monitoring,
   the waveform view. Hot cues, quantize, deck count and the other settings already have their own storage keys.

   Pure logic, no DOM: works in the browser (window.DeckState) and in Node (require). Stored data is never trusted:
   sanitize() drops anything of the wrong type and clamps numbers to their range, so corrupt or hand-edited storage
   can only ever yield a valid (possibly empty) state. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DeckState = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KEY = 'djDeckState';
  const VERSION = 1;
  const DECK_IDS = ['a', 'b', 'c', 'd'];
  const BANDS = ['low', 'mid', 'high'];
  const TEMPO_RANGES = [0.08, 0.16, 0.25, 0.5];
  const TEMPO_RANGE_DEFAULT = 0.25;
  // tempoRangeV 2 marks a range the DJ chose after the default widened from ±16% to ±25%; older saves start on the new default
  const TEMPO_RANGE_V = 2;
  const FX_TYPES_MAX_LEN = 24;

  // a finite number clamped to [lo, hi]; anything else gives the fallback
  function num(v, lo, hi, fallback) {
    if (typeof v !== 'number' || !isFinite(v)) return fallback;
    return Math.min(hi, Math.max(lo, v));
  }
  const bool = v => v === true;
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  function sanitizeDeck(d) {
    if (!isObj(d)) return null;
    const eq = isObj(d.eq) ? d.eq : {}, kill = isObj(d.kill) ? d.kill : {}, loop = isObj(d.loop) ? d.loop : {};
    const inT = num(loop.inT, 0, 1e5, null), outT = num(loop.outT, 0, 1e5, null);
    const loopOk = inT != null && outT != null && outT > inT;
    const out = {
      file: typeof d.file === 'string' && d.file ? d.file : null,   // null = an empty deck (its settings still restore)
      pos: num(d.pos, 0, 1e5, 0),
      tempoRange: d.tempoRangeV === TEMPO_RANGE_V && TEMPO_RANGES.includes(d.tempoRange) ? d.tempoRange : TEMPO_RANGE_DEFAULT,
      tempoRangeV: TEMPO_RANGE_V,
      rate: 0,
      keylock: d.keylock === undefined ? true : bool(d.keylock),
      gain: num(d.gain, -12, 12, 0),
      eq: {}, kill: {},
      filter: num(d.filter, -1, 1, 0),
      fx: num(d.fx, 0, 1, 0),
      fxType: typeof d.fxType === 'string' && d.fxType.length <= FX_TYPES_MAX_LEN ? d.fxType : null,
      vol: num(d.vol, -40, 12, 0),
      loop: { inT: loopOk ? inT : null, outT: loopOk ? outT : null, on: loopOk && bool(loop.on) },
    };
    out.rate = num(d.rate, 1 - out.tempoRange, 1 + out.tempoRange, 1);
    BANDS.forEach(b => { out.eq[b] = num(eq[b], -12, 12, 0); out.kill[b] = bool(kill[b]); });
    return out;
  }

  // raw: anything JSON.parse gave back. Returns { decks: { a: {...}, ... }, xfader, master } (every field optional)
  function sanitize(raw) {
    const out = { decks: {}, xfader: null, master: null };
    if (!isObj(raw) || raw.v !== VERSION) return out;
    if (isObj(raw.decks)) DECK_IDS.forEach(id => { const d = sanitizeDeck(raw.decks[id]); if (d) out.decks[id] = d; });
    out.xfader = num(raw.xfader, 0, 1, null);
    out.master = num(raw.master, -40, 12, null);
    return out;
  }

  function serialize(state) { return JSON.stringify(Object.assign({ v: VERSION }, state)); }

  // storage: anything with getItem/setItem/removeItem (localStorage); null or a throwing storage is tolerated
  function createStore(storage, key) {
    key = key || KEY;
    return {
      load() {
        try {
          const s = storage && storage.getItem(key);
          return sanitize(s ? JSON.parse(s) : null);
        } catch (e) { return sanitize(null); }
      },
      // skips the write when nothing changed since the last one, so the periodic save costs nothing at rest
      save(state) {
        try {
          if (!storage) return false;
          const s = serialize(state);
          if (s === this._last) return false;
          storage.setItem(key, s);
          this._last = s;
          return true;
        } catch (e) { return false; }
      },
      clear() { try { if (storage) storage.removeItem(key); this._last = null; } catch (e) {} },
    };
  }

  return { KEY, VERSION, sanitize, serialize, createStore };
});
