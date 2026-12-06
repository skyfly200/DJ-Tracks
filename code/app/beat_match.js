/* Beat matching maths for the DJ Desk's Auto sync.
   Pure logic, no DOM and no audio: works in the browser (window.BeatMatch) and in Node (module.exports) so it can be unit tested.
   A beat grid is an ascending array of beat times in seconds (track time); beat 0 is taken as the first downbeat. */
(function (root) {
  // fractional beat index of a time in a grid, extrapolating past the ends; null if the grid is too short
  function beatPos(beats, sec) {
    const n = beats ? beats.length : 0;
    if (n < 2) return null;
    if (sec <= beats[0]) return (sec - beats[0]) / (beats[1] - beats[0]);
    if (sec >= beats[n - 1]) return n - 1 + (sec - beats[n - 1]) / (beats[n - 1] - beats[n - 2]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= sec) lo = m; else hi = m; }
    return lo + (sec - beats[lo]) / (beats[lo + 1] - beats[lo]);
  }

  // inverse of beatPos: the time of a fractional beat index, extrapolating past the ends
  function beatTime(beats, b) {
    const n = beats.length;
    if (b <= 0) return beats[0] + b * (beats[1] - beats[0]);
    if (b >= n - 1) return beats[n - 1] + (b - n + 1) * (beats[n - 1] - beats[n - 2]);
    const i = Math.floor(b);
    return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
  }

  // quantize: snap a time to the nearest grid step (q beats; 0 or no grid leaves it alone), never before 0
  function snapToGrid(beats, sec, q) {
    if (!q || !beats || beats.length < 2) return sec;
    return Math.max(0, beatTime(beats, Math.round(beatPos(beats, sec) / q) * q));
  }

  // position inside the current beat, 0 <= phase < 1
  function beatPhase(beats, sec) {
    const p = beatPos(beats, sec);
    return p == null ? null : p - Math.floor(p);
  }

  // shortest signed distance between two phases, in beats, in [-0.5, 0.5)
  function wrapPhase(d) { return d - Math.floor(d + 0.5); }

  // how far the deck's beat is ahead of the master's beat, in beats, in [-0.5, 0.5).
  // Positive: the deck is ahead and must slow down (or step back); negative: it is behind.
  function phaseError(masterBeats, masterSec, deckBeats, deckSec) {
    const m = beatPhase(masterBeats, masterSec), d = beatPhase(deckBeats, deckSec);
    return m == null || d == null ? null : wrapPhase(d - m);
  }

  // the playback rate that makes the deck's BPM equal the master's played BPM
  function tempoRate(masterPlayedBpm, deckBpm) {
    return masterPlayedBpm > 0 && deckBpm > 0 ? masterPlayedBpm / deckBpm : null;
  }

  // a small speed factor (about 1) that pulls the phase error to zero: gentle for small errors, capped so
  // the push stays inaudible. Errors under deadMs (seconds of track time) are left alone.
  function correctionFactor(errBeats, secPerBeat, opts) {
    const o = Object.assign({ gain: 0.2, max: 0.04, deadMs: 4 }, opts);
    if (errBeats == null || Math.abs(errBeats * secPerBeat * 1000) < o.deadMs) return 1;
    return 1 - Math.max(-o.max, Math.min(o.max, errBeats * o.gain));
  }

  // seconds to move the deck by (positive = forward) so its beats land on the master's at once
  function jumpSeconds(errBeats, secPerBeat) { return -errBeats * secPerBeat; }

  // what the sync status chip shows
  //   off: auto sync not switched on     wait: no playing deck to follow     tempo: tempo matched, no grid to align phase
  //   syncing: still pulling the phase in     locked: within lockMs
  function syncState(s) {
    if (!s.enabled) return { state: 'off' };
    if (!s.hasSource) return { state: 'wait' };
    if (s.errBeats == null) return { state: 'tempo' };
    const ms = s.errBeats * s.secPerBeat * 1000;
    return { state: Math.abs(ms) <= (s.lockMs == null ? 15 : s.lockMs) ? 'locked' : 'syncing', ms };
  }

  const api = { beatPos, beatTime, snapToGrid, beatPhase, wrapPhase, phaseError, tempoRate, correctionFactor, jumpSeconds, syncState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BeatMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
