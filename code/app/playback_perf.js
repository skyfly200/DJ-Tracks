/* Playback stability helpers for the DJ Desk: the playback mode setting (Low latency / Balanced / Safe) and a small
   byte-limited LRU cache used to keep decoded waveform data and preloaded track files in memory.
   Pure logic, no DOM: works in the browser (window.PlaybackPerf) and in Node (module.exports) so it can be unit tested. */
(function (root) {
  'use strict';
  const KEY = 'djPlaybackMode';
  // latencyHint is the AudioContext output buffer: a bigger buffer survives main-thread hiccups but adds delay.
  // frameMs is how often the meters, scope and spectrum redraw. envelope=false keeps the precomputed peaks and
  // never decodes the whole track for the fine waveform. scope=false skips the scope and spectrum drawing.
  const MODES = {
    low:      { label: 'Low latency', latencyHint: 'interactive', frameMs: 16, envelope: true,  scope: true },
    balanced: { label: 'Balanced',    latencyHint: 'balanced',    frameMs: 33, envelope: true,  scope: true },
    safe:     { label: 'Safe',        latencyHint: 'playback',    frameMs: 66, envelope: false, scope: false }
  };
  const DEFAULT_MODE = 'balanced';

  function normalize(mode) { return Object.prototype.hasOwnProperty.call(MODES, mode) ? mode : DEFAULT_MODE; }
  function settings(mode) { return MODES[normalize(mode)]; }
  function load(storage) { try { return normalize(storage && storage.getItem(KEY)); } catch (e) { return DEFAULT_MODE; } }
  function save(storage, mode) { try { storage && storage.setItem(KEY, normalize(mode)); } catch (e) {} }

  // Least-recently-used cache limited by total cost (bytes) and, optionally, entry count. get() refreshes an entry.
  function createLru(maxCost, maxEntries) {
    const map = new Map();
    let total = 0;
    function trim() {
      while (map.size > 1 && (total > maxCost || (maxEntries && map.size > maxEntries))) {
        const k = map.keys().next().value;
        total -= map.get(k).cost;
        map.delete(k);
      }
    }
    return {
      get(k) {
        if (!map.has(k)) return undefined;
        const e = map.get(k); map.delete(k); map.set(k, e);
        return e.value;
      },
      has(k) { return map.has(k); },
      set(k, value, cost) {
        if (map.has(k)) { total -= map.get(k).cost; map.delete(k); }
        map.set(k, { value, cost: cost || 0 });
        total += cost || 0;
        trim();
      },
      delete(k) { if (map.has(k)) { total -= map.get(k).cost; map.delete(k); } },
      get size() { return map.size; },
      get cost() { return total; }
    };
  }

  // A paused or off-screen deck only needs a redraw when something it shows changed, or now and then as a safety net.
  function needsRedraw(playing, sig, lastSig, sinceMs, idleMs) {
    return !!playing || sig !== lastSig || sinceMs >= (idleMs || 500);
  }

  const api = { KEY, MODES, DEFAULT_MODE, normalize, settings, load, save, createLru, needsRedraw };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PlaybackPerf = api;
})(typeof window !== 'undefined' ? window : globalThis);
