/* Playlist stem queue: runs the existing per-track stem flow (/api/stems) for a list of files, one at a time.
   Tracks that already have stems are skipped. Pure logic, no DOM: works in the browser (window.StemQueue) and in Node (require).
   The server does the separation (separate_stems.py); this only asks it and polls for progress. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StemQueue = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const url = file => '/api/stems?file=' + encodeURIComponent(file);

  // same wording as the deck's status line
  function progressText(st) {
    if (!st || !st.device || st.device === 'detecting') return 'starting';
    const pct = st.total ? ' ' + Math.round(100 * (st.done || 0) / st.total) + '%' : '';
    return st.device + pct;
  }

  /* opts: fetch (default global fetch), sleep(ms), pollMs, onChange(state).
     state: { running, cancelled, total, index, current, currentText, done[], skipped[], failed[], error } */
  function createStemQueue(opts) {
    opts = opts || {};
    const doFetch = opts.fetch || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const sleep = opts.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const pollMs = opts.pollMs || 2000;
    const state = { running: false, cancelled: false, total: 0, index: 0, current: null, currentText: '', done: [], skipped: [], failed: [], error: null };
    const emit = () => { if (opts.onChange) opts.onChange(state); };
    const getJson = async (file, method) => {
      const r = await doFetch(url(file), { method: method || 'GET', cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    };

    async function runOne(file) {
      let st = await getJson(file);
      if (st.status === 'ready') { state.skipped.push(file); return; }
      if (st.status === 'none') {
        st = await getJson(file, 'POST');
        if (st.status === 'ready') { state.skipped.push(file); return; }
      }
      // running (ours, or started earlier from a deck): wait for it
      for (;;) {
        if (state.cancelled) return;
        state.currentText = progressText(st);
        emit();
        await sleep(pollMs);
        if (state.cancelled) return;
        st = await getJson(file);
        if (st.status === 'ready') { state.done.push(file); return; }
        if (st.status === 'none') { state.failed.push(file); return; }
      }
    }

    async function start(files) {
      if (state.running) return state;
      const list = [...new Set(files || [])];
      Object.assign(state, { running: true, cancelled: false, total: list.length, index: 0, current: null, currentText: '', done: [], skipped: [], failed: [], error: null });
      emit();
      if (!doFetch) { state.error = 'fetch is not available'; state.running = false; emit(); return state; }
      for (const file of list) {
        if (state.cancelled) break;
        state.current = file; state.currentText = '';
        emit();
        try { await runOne(file); }
        catch (e) { state.error = 'Stem separation needs the local server (dashboard_server.py).'; break; }  // server down: stop, do not mark every track failed
        if (!state.cancelled) state.index++;
      }
      state.running = false; state.current = null; state.currentText = '';
      emit();
      return state;
    }

    // the track being separated keeps running on the server; the queue just stops after it is left
    function cancel() { state.cancelled = true; }

    return { state, start, cancel };
  }

  function summary(s) {
    if (s.error) return s.error;
    const bits = [];
    if (s.running) bits.push('Track ' + Math.min(s.index + 1, s.total) + ' of ' + s.total + (s.currentText ? ' (' + s.currentText + ')' : ''));
    else if (s.cancelled) bits.push('Stopped');
    else if (s.total) bits.push('Finished');
    if (s.done.length) bits.push(s.done.length + ' separated');
    if (s.skipped.length) bits.push(s.skipped.length + ' already had stems');
    if (s.failed.length) bits.push(s.failed.length + ' failed (see stems/logs)');
    return bits.join(', ');
  }

  return { createStemQueue, progressText, summary };
});
