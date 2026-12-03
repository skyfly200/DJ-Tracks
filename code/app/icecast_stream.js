/* Icecast streaming for the DJ Desk: encodes the mains mix with MediaRecorder and posts the chunks to dashboard_server.py,
   which holds the connection to the Icecast source port (see icecast_source.py). Free of DOM code so the tests can drive it
   with a mocked MediaRecorder and fetch. The server decides when the encoder must restart (a new connection needs a fresh
   container header), so reconnecting after a drop needs no logic here beyond obeying `restart` in the status. */
(function (root) {
  const KEYS = { settings: 'djStreamSettings', password: 'djStreamPassword' };
  const DEFAULTS = { host: '', port: 8000, mount: '/mix.webm', bitrate: 128, name: 'DJ Desk mix', tls: false };
  const MIMES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm'];
  const CHUNK_MS = 500;
  const POLL_MS = 1000;

  function pickMime(MR) {
    if (!MR || !MR.isTypeSupported) return '';
    return MIMES.find(m => MR.isTypeSupported(m)) || '';
  }

  // Saved settings. The source password is kept under its own key and never mixed into anything that is logged or sent back.
  function createStore(storage) {
    const get = k => { try { return storage.getItem(k); } catch (e) { return null; } };
    const set = (k, v) => { try { storage.setItem(k, v); } catch (e) {} };
    return {
      load() {
        let s = {};
        try { s = JSON.parse(get(KEYS.settings) || '{}') || {}; } catch (e) {}
        return Object.assign({}, DEFAULTS, s, { password: get(KEYS.password) || '' });
      },
      save(cfg) {
        const { password, ...rest } = cfg;
        set(KEYS.settings, JSON.stringify(rest));
        set(KEYS.password, password || '');
      }
    };
  }

  // Returns an error message for settings that cannot work, or '' when they look fine. The server validates again.
  function validate(cfg) {
    if (!String(cfg.host || '').trim()) return 'Enter the server host name or IP address.';
    const port = Number(cfg.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return 'The port must be between 1 and 65535.';
    if (!/^\/?[A-Za-z0-9._\-\/]+$/.test(String(cfg.mount || '').trim())) return 'Enter the mount point, for example /mix.webm.';
    if (!cfg.password) return 'Enter the source password.';
    const br = Number(cfg.bitrate);
    if (!Number.isFinite(br) || br < 16 || br > 320) return 'The bitrate must be between 16 and 320 kbps.';
    return '';
  }

  function describe(st) {
    if (!st) return 'Not streaming.';
    switch (st.state) {
      case 'live': return 'On air: ' + st.target + ' (' + fmtTime(st.seconds) + ', ' + (st.bytes / 1024 | 0) + ' KB sent)';
      case 'connecting': return 'Connecting to ' + st.target + ' ...';
      case 'reconnecting': return st.message || 'Reconnecting ...';
      case 'error': return 'Stream stopped: ' + (st.message || 'unknown error');
      case 'stopped': case 'idle': default: return 'Not streaming.';
    }
  }
  function fmtTime(s) {
    s = s | 0; const p = n => String(n).padStart(2, '0');
    return (s >= 3600 ? (s / 3600 | 0) + ':' : '') + p((s / 60 | 0) % 60) + ':' + p(s % 60);
  }

  /* deps: { stream: MediaStream of the mains, MediaRecorder, fetch, onStatus(text, state), setInterval, clearInterval } */
  function createStreamer(deps) {
    const MR = deps.MediaRecorder, doFetch = deps.fetch;
    const setT = deps.setInterval || setInterval, clearT = deps.clearInterval || clearInterval;
    let recorder = null, timer = null, active = false, lastRestart = 0, chain = Promise.resolve(), mime = '', bitrate = 128, firstChunk = true;
    const report = (st, text) => { if (deps.onStatus) deps.onStatus(text != null ? text : describe(st), st ? st.state : 'idle'); };

    async function call(path, opts) {
      const r = await doFetch(path, opts);
      let body = {};
      try { body = await r.json(); } catch (e) {}
      if (!r.ok) { const err = new Error(body.error || 'Server answered ' + r.status + '.'); err.status = r.status; throw err; }
      return body;
    }

    function onStatus(st) {
      if (!active) return;
      report(st);
      if (st.state === 'error') { halt(false); return; }
      if (st.state === 'live' && st.restart !== lastRestart) { lastRestart = st.restart; startRecorder(); }
      if (st.state === 'reconnecting') stopRecorder();   // nothing to send until the server is connected again
    }

    function startRecorder() {
      stopRecorder();
      firstChunk = true;
      const opts = { audioBitsPerSecond: bitrate * 1000 };
      if (mime) opts.mimeType = mime;
      recorder = new MR(deps.stream, opts);
      recorder.ondataavailable = ev => {
        if (!ev.data || !ev.data.size) return;
        const header = firstChunk; firstChunk = false;
        const blob = ev.data;
        chain = chain.then(() => doFetch('/api/stream/data?header=' + (header ? 1 : 0), { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } })
          .then(r => r.json()).then(onStatus)).catch(() => {});
      };
      recorder.start(CHUNK_MS);
    }
    function stopRecorder() {
      const r = recorder; recorder = null;
      if (r) { r.ondataavailable = null; try { if (r.state !== 'inactive') r.stop(); } catch (e) {} }
    }
    function halt(tellServer) {
      active = false;
      if (timer) { clearT(timer); timer = null; }
      stopRecorder();
      return tellServer ? call('/api/stream/stop', { method: 'POST' }).catch(() => {}) : Promise.resolve();
    }

    return {
      isActive: () => active,
      async start(cfg) {
        const bad = validate(cfg);
        if (bad) { report(null, bad); return false; }
        mime = pickMime(MR);
        if (!MR || !mime) { report(null, 'This browser cannot encode Opus audio for streaming.'); return false; }
        bitrate = Number(cfg.bitrate);
        const body = Object.assign({}, cfg, { contentType: mime.split(';')[0] });
        report(null, 'Connecting ...');
        let st;
        try { st = await call('/api/stream/start', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }); }
        catch (e) { report(null, 'Could not start streaming: ' + e.message); return false; }
        active = true; lastRestart = st.restart || 0; chain = Promise.resolve();
        report(st);
        timer = setT(async () => {
          try { onStatus(await call('/api/stream')); }
          catch (e) { if (active) report(null, 'Lost contact with the desk server: ' + e.message); }
        }, POLL_MS);
        return true;
      },
      async stop() { await halt(true); report(null, 'Not streaming.'); }
    };
  }

  const api = { KEYS, DEFAULTS, CHUNK_MS, pickMime, createStore, validate, describe, createStreamer };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.IcecastStream = api;
})(typeof window !== 'undefined' ? window : globalThis);
