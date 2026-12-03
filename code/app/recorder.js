/* Show recorder for the DJ Desk. Records the mains mix (taken after the limiter, so it includes the microphone) as WebM/Opus and
   streams it to the local server in one-second chunks, so a crash or a closed window loses at most the last second.
   No DOM code here: the engine passes in the audio tap and the server calls, and the tests pass in fakes. */
(function (root) {
  const MIME_CHOICES = ['audio/webm;codecs=opus', 'audio/webm'];
  const CHUNK_MS = 1000;
  const UPLOAD_TRIES = 3;

  const p2 = n => String(n).padStart(2, '0');

  // show-2026-12-03_21-45-10.webm, in local time so it matches the clock on the night.
  function fileName(date) {
    const d = date instanceof Date ? date : new Date(date);
    return 'show-' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '_' +
      p2(d.getHours()) + '-' + p2(d.getMinutes()) + '-' + p2(d.getSeconds()) + '.webm';
  }

  // 0:07, 12:03, 1:02:03
  function formatElapsed(ms) {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h ? h + ':' + p2(m) + ':' + p2(sec) : m + ':' + p2(sec);
  }

  function pickMime(MR) {
    if (!MR) return '';
    if (typeof MR.isTypeSupported !== 'function') return MIME_CHOICES[1];
    return MIME_CHOICES.find(m => MR.isTypeSupported(m)) || '';
  }

  /* deps: { MediaRecorder, getStream(): MediaStream, releaseStream(), api: { start(name), chunk(id, blob), stop(id) },
             now(): ms, onChange(state) }
     state: { status: 'idle'|'starting'|'recording'|'stopping', name, path, error, startedAt } */
  function createRecorder(deps) {
    const now = deps.now || Date.now;
    let state = { status: 'idle', name: '', path: '', error: '', startedAt: 0 };
    let rec = null, id = null, queue = Promise.resolve(), failed = 0;
    const set = patch => { state = Object.assign({}, state, patch); if (deps.onChange) deps.onChange(state); };

    function send(blob) {
      queue = queue.then(async () => {
        let lastErr = null;
        for (let i = 0; i < UPLOAD_TRIES; i++) {
          try { await deps.api.chunk(id, blob); return; } catch (e) { lastErr = e; }
        }
        failed++;
        set({ error: 'Part of the recording could not be saved' + (lastErr && lastErr.message ? ' (' + lastErr.message + ')' : '') + '.' });
      });
    }

    async function start() {
      if (state.status !== 'idle') return false;
      const MR = deps.MediaRecorder;
      const mime = pickMime(MR);
      if (!mime) { set({ error: 'This browser cannot record WebM/Opus audio.' }); return false; }
      set({ status: 'starting', error: '', name: '', path: '' });
      let stream = null;
      try {
        const info = await deps.api.start(fileName(new Date(now())));
        id = info.id;
        stream = deps.getStream();
        failed = 0; queue = Promise.resolve();
        rec = new MR(stream, { mimeType: mime, audioBitsPerSecond: 128000 });
        rec.ondataavailable = e => { if (e.data && e.data.size) send(e.data); };
        rec.onerror = e => set({ error: 'The recorder stopped: ' + ((e && e.error && e.error.message) || 'unknown error') });
        rec.start(CHUNK_MS);
        set({ status: 'recording', name: info.name, path: info.path || '', startedAt: now() });
        return true;
      } catch (e) {
        if (stream && deps.releaseStream) deps.releaseStream();
        rec = null; id = null;
        set({ status: 'idle', error: 'Could not start recording: ' + (e && e.message ? e.message : e) });
        return false;
      }
    }

    async function stop() {
      if (state.status !== 'recording' || !rec) return null;
      set({ status: 'stopping' });
      const r = rec, rid = id;
      await new Promise(resolve => {
        r.onstop = resolve;
        try { r.stop(); } catch (e) { resolve(); }
      });
      await queue;                       // the last chunk arrives with the stop event
      let res = null;
      try { res = await deps.api.stop(rid); } catch (e) { set({ error: 'Could not finish the file: ' + (e && e.message ? e.message : e) }); }
      if (deps.releaseStream) deps.releaseStream();
      const done = { name: state.name, path: (res && res.path) || state.path, bytes: res ? res.bytes : 0, durationMs: now() - state.startedAt, complete: failed === 0 };
      rec = null; id = null;
      set({ status: 'idle', path: done.path });
      return done;
    }

    return { start, stop, state: () => state, elapsed: () => (state.status === 'recording' || state.status === 'stopping') ? now() - state.startedAt : 0 };
  }

  const api = { fileName, formatElapsed, pickMime, createRecorder, CHUNK_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ShowRecorder = api;
})(typeof window !== 'undefined' ? window : globalThis);
