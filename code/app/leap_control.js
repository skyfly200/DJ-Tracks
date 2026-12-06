/* Leap Motion (Ultraleap) hand-gesture control for the DJ Desk.
   Load after leap_gestures.js and dj_engine.js. It waits for the desk to appear, then adds a small "Leap" panel.

   How it connects: the Leap / Ultraleap tracking service serves hand frames as JSON over a local WebSocket
   (ws://127.0.0.1:6437/v6.json). Older Leap services (v2 to v4 "Orion") do this out of the box; for Ultraleap
   Gemini (v5+) run Ultraleap's open source "UltraleapTrackingWebSocket" bridge, which speaks the same protocol.

   How it drives the desk: if window.DJControls exists (the shared control layer used for MIDI), gestures call
   DJControls.set / trigger with its control IDs, and gestures left unmapped here are passed to
   DJControls.input('leap:<hand>.<gesture>', ...) so they can be bound from the MIDI mapping panel instead.
   Without DJControls it falls back to driving the desk's own buttons, faders and knobs.

   Mappings and tuning are saved in localStorage under 'djLeapConfig'. */
(function () {
  'use strict';
  const G = window.LeapGestures;
  if (!G) { console.warn('[leap] leap_gestures.js must load before leap_control.js'); return; }

  const STORE_KEY = 'djLeapConfig';
  const DECKS = ['a', 'b', 'c', 'd'];

  // ---- actions a gesture can drive. {deck} is replaced by the deck the hand controls. ----
  // continuous actions take a delta as a fraction of the full range; triggers fire once.
  const ACTIONS = {
    none: { label: '— nothing —', kind: 'any' },
    'deck.{deck}.vol': { label: 'Channel volume', kind: 'continuous' },
    'deck.{deck}.fx.amount': { label: 'FX amount', kind: 'continuous' },
    'deck.{deck}.eq.low': { label: 'EQ low', kind: 'continuous' },
    'deck.{deck}.eq.mid': { label: 'EQ mid', kind: 'continuous' },
    'deck.{deck}.eq.high': { label: 'EQ high', kind: 'continuous' },
    'deck.{deck}.tempo': { label: 'Tempo', kind: 'continuous' },
    'mixer.crossfader': { label: 'Crossfader', kind: 'continuous' },
    'mixer.master': { label: 'Master volume', kind: 'continuous' },
    'deck.{deck}.play': { label: 'Play / pause', kind: 'trigger' },
    'deck.{deck}.pfl': { label: 'Cue (headphones)', kind: 'trigger' },
    'deck.{deck}.sync': { label: 'Sync', kind: 'trigger' },
    'deck.{deck}.loop.beat.4': { label: 'Loop 4 beats', kind: 'trigger' },
    'deck.{deck}.loop.beat.8': { label: 'Loop 8 beats', kind: 'trigger' },
    'deck.{deck}.loop.toggle': { label: 'Loop on / off', kind: 'trigger' },
    'deck.{deck}.loop.clear': { label: 'Clear loop', kind: 'trigger' },
    'deck.{deck}.nudge.back': { label: 'Nudge back', kind: 'trigger' },
    'deck.{deck}.nudge.fwd': { label: 'Nudge forward', kind: 'trigger' },
  };

  const DEFAULT_CONFIG = {
    enabled: false,
    url: 'ws://127.0.0.1:6437/v6.json',
    hands: { left: 'a', right: 'b' },
    map: {
      pinchVertical: 'deck.{deck}.vol',
      pinchHorizontal: 'deck.{deck}.eq.low',
      grabTwist: 'deck.{deck}.fx.amount',
      grabTap: 'deck.{deck}.play',
      swipeLeft: 'deck.{deck}.nudge.back',
      swipeRight: 'deck.{deck}.nudge.fwd',
      swipeDown: 'deck.{deck}.loop.beat.4',
      swipeUp: 'deck.{deck}.loop.clear',
      twoHandPinch: 'mixer.crossfader',
    },
    tuning: { sensitivity: 1, invertTwist: false, swipeSpeed: G.DEFAULT_TUNING.swipeSpeed },
  };

  function loadConfig() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) {}
    return {
      enabled: !!saved.enabled,
      url: saved.url || DEFAULT_CONFIG.url,
      hands: Object.assign({}, DEFAULT_CONFIG.hands, saved.hands),
      map: Object.assign({}, DEFAULT_CONFIG.map, saved.map),
      tuning: Object.assign({}, DEFAULT_CONFIG.tuning, saved.tuning),
    };
  }
  function saveConfig() { try { localStorage.setItem(STORE_KEY, JSON.stringify(config)); } catch (e) {} }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---- adapter: shared DJControls layer if present, otherwise the desk's own DOM controls ----
  function sharedControls() {
    const c = window.DJControls;
    return c && typeof c.set === 'function' && typeof c.get === 'function' ? c : null;
  }

  function sharedRange(c, id) {
    const meta = typeof c.list === 'function' ? c.list().find(x => x.id === id) : null;
    return meta && isFinite(meta.min) && isFinite(meta.max) ? meta : null;
  }

  // the fallback: each control ID maps to the element that already drives it on the desk
  function domControl(root, id) {
    const m = id.match(/^deck\.([a-d])\.(.+)$/);
    if (m) {
      const deck = root.querySelector('#deck' + m[1].toUpperCase());
      const U = m[1].toUpperCase(), what = m[2];
      const btn = sel => ({ type: 'button', el: deck && deck.querySelector(sel) });
      const knob = p => ({ type: 'knob', el: root.querySelector(`.knob[data-fx="${m[1]}"][data-p="${p}"]`) });
      switch (what) {
        case 'play': return btn('[data-act=play]');
        case 'pfl': return btn('[data-act=cue]');
        case 'sync': return btn('[data-act=sync]');
        case 'loop.toggle': return btn('[data-act=loopToggle]');
        case 'loop.clear': return btn('[data-act=loopClear]');
        case 'nudge.back': case 'bend.down': return btn('[data-act=nudge][data-d^="-"]');
        case 'nudge.fwd': case 'bend.up': return btn('[data-act=nudge]:not([data-d^="-"])');
        case 'vol': return { type: 'range', el: root.querySelector(`[data-role=vol${U}]`) };
        case 'tempo': return { type: 'range', el: root.querySelector(`[data-role=rate${U}]`) };
        case 'fx.amount': return knob('fx');
        case 'eq.low': return knob('low');
        case 'eq.mid': return knob('mid');
        case 'eq.high': return knob('high');
      }
      const lb = what.match(/^loop\.beat\.(\d+)$/);
      if (lb) return btn(`[data-act=loopBeat][data-beats="${lb[1]}"]`);
      return null;
    }
    if (id === 'mixer.crossfader') return { type: 'range', el: root.querySelector('[data-role=xfader]') };
    if (id === 'mixer.master') return { type: 'range', el: root.querySelector('[data-role=master]') };
    return null;
  }

  function applyContinuous(id, delta) {
    const c = sharedControls();
    if (c) {
      const meta = sharedRange(c, id);
      if (meta) { c.set(id, clamp(Number(c.get(id)) + delta * (meta.max - meta.min), meta.min, meta.max)); return true; }
    }
    const ctl = deskRoot && domControl(deskRoot, id);
    if (!ctl || !ctl.el) return false;
    const el = ctl.el;
    if (ctl.type === 'range') {
      const min = Number(el.min) || 0, max = Number(el.max) || 1;
      el.value = clamp(Number(el.value) + delta * (max - min), min, max);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    if (ctl.type === 'knob' && typeof el._set === 'function') {
      const min = Number(el.dataset.min), max = Number(el.dataset.max);
      const cur = typeof el._get === 'function' ? el._get() : (el._leapValue != null ? el._leapValue : Number(el.dataset.def));
      const v = clamp(cur + delta * (max - min), min, max);
      el._leapValue = v;
      el._set(v);
      return true;
    }
    return false;
  }

  function applyTrigger(id) {
    const c = sharedControls();
    if (c && typeof c.trigger === 'function') {
      try { c.trigger(id); return true; } catch (e) { /* unknown id: fall through to the desk buttons */ }
    }
    const ctl = deskRoot && domControl(deskRoot, id);
    if (!ctl || !ctl.el) return false;
    ctl.el.click();
    return true;
  }

  // ---- gesture events -> actions ----
  function deckFor(hand) {
    return hand === 'left' || hand === 'right' ? config.hands[hand] : null;
  }

  function handleEvent(ev) {
    if (ev.kind === 'state') { hud.setHand(ev.hand, ev.mode); return; }
    const action = config.map[ev.gesture] || 'none';
    if (action === 'none') {
      // not mapped here: offer it to the shared mapping layer (MIDI-learn style)
      const c = sharedControls();
      if (c && typeof c.input === 'function') {
        const key = 'leap:' + ev.hand + '.' + ev.gesture;
        if (ev.kind === 'trigger') { c.input(key, 1, { kind: 'btn', source: 'leap' }); c.input(key, 0, { kind: 'btn', source: 'leap' }); }
        else c.input(key, ev.delta * 128, { kind: 'rel', source: 'leap' });   // 'rel' counts steps of 1/128 of the range
      }
      return;
    }
    const deck = deckFor(ev.hand);
    if (action.includes('{deck}') && !deck) return;
    const id = action.replace('{deck}', deck);
    const ok = ev.kind === 'trigger' ? applyTrigger(id) : applyContinuous(id, ev.delta);
    if (ok) hud.flash(ev, id);
  }

  // ---- WebSocket transport ----
  let ws = null, retryTimer = null, lastFrameAt = 0;
  const recognizer = G.createRecognizer();

  function connect() {
    disconnect();
    if (!config.enabled) return;
    hud.setStatus('connecting');
    try { ws = new WebSocket(config.url); } catch (e) { hud.setStatus('error'); scheduleRetry(); return; }
    ws.onopen = () => {
      hud.setStatus('waiting');
      // ask for frames even when the browser window is not focused, and skip the service's own gestures
      try { ws.send(JSON.stringify({ background: true })); ws.send(JSON.stringify({ enableGestures: false })); ws.send(JSON.stringify({ focused: true })); } catch (e) {}
    };
    ws.onmessage = msg => {
      let data;
      try { data = JSON.parse(msg.data); } catch (e) { return; }
      if (!data || !Array.isArray(data.hands)) {
        if (data && data.event && data.event.type === 'deviceEvent') hud.setStatus(data.event.state && data.event.state.streaming === false ? 'nodevice' : 'waiting');
        return;
      }
      lastFrameAt = performance.now();
      hud.setStatus('tracking');
      recognizer.update(data).forEach(handleEvent);
    };
    ws.onclose = () => { ws = null; if (config.enabled) { hud.setStatus('offline'); scheduleRetry(); } };
    ws.onerror = () => {};
  }
  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (config.enabled && !ws) connect(); }, 3000);
  }
  function disconnect() {
    clearTimeout(retryTimer);
    if (ws) { const w = ws; ws = null; w.onclose = null; try { w.close(); } catch (e) {} }
    recognizer.reset();
    hud.setHand('left', 'gone'); hud.setHand('right', 'gone');
    hud.setStatus(config.enabled ? 'offline' : 'off');
  }

  // ---- panel ----
  const STATUS_TEXT = {
    off: 'Off', connecting: 'Connecting…', waiting: 'Connected, no hands yet', tracking: 'Tracking',
    offline: 'No Leap service found (retrying)', nodevice: 'Service running, controller unplugged', error: 'Cannot open connection',
  };
  const MODE_TEXT = { gone: '—', open: 'open', pinch: 'pinch', grab: 'fist', twist: 'twist', twoHand: 'both pinch' };

  const hud = {
    el: null,
    setStatus(s) {
      if (!this.el) return;
      this.el.querySelector('[data-leap=status]').textContent = STATUS_TEXT[s] || s;
      this.el.dataset.status = s;
    },
    setHand(hand, mode) {
      if (!this.el) return;
      const h = this.el.querySelector(`[data-leap-hand=${hand}]`);
      if (h) { h.dataset.mode = mode; h.querySelector('.leap-mode').textContent = MODE_TEXT[mode] || mode; }
    },
    flash(ev, id) {
      if (!this.el) return;
      const g = G.GESTURES[ev.gesture];
      this.el.querySelector('[data-leap=last]').textContent = (g ? g.label : ev.gesture) + ' → ' + id;
    },
  };

  function optionList(kind, selected) {
    return Object.keys(ACTIONS).filter(k => ACTIONS[k].kind === 'any' || ACTIONS[k].kind === kind)
      .map(k => `<option value="${k}"${k === selected ? ' selected' : ''}>${ACTIONS[k].label}</option>`).join('');
  }
  function deckOptions(selected) {
    return DECKS.map(d => `<option value="${d}"${d === selected ? ' selected' : ''}>Deck ${d.toUpperCase()}</option>`).join('');
  }

  function injectStyles() {
    if (document.getElementById('leapStyles')) return;
    const st = document.createElement('style');
    st.id = 'leapStyles';
    st.textContent = `
.leap-panel { position: fixed; left: 14px; bottom: 78px; z-index: 75; display: none; font: 11px/1.35 'Inter', system-ui, sans-serif; color: #d9d9de;
  background: #1f1f25; border: 1px solid #2c2c35; border-radius: 6px; box-shadow: 0 6px 24px rgba(0,0,0,.45); width: 250px; max-width: calc(100vw - 74px); }
.leap-panel * { box-sizing: border-box; }
.leap-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; cursor: pointer; user-select: none; }
.leap-head b { font-size: 10px; letter-spacing: .14em; text-transform: uppercase; color: #cfcfd6; }
.leap-dot { width: 8px; height: 8px; border-radius: 50%; background: #4a4a55; flex: none; }
.leap-panel[data-status=tracking] .leap-dot { background: #39ff88; box-shadow: 0 0 6px #39ff88; }
.leap-panel[data-status=waiting] .leap-dot, .leap-panel[data-status=connecting] .leap-dot { background: #ffb020; }
.leap-panel[data-status=offline] .leap-dot, .leap-panel[data-status=nodevice] .leap-dot, .leap-panel[data-status=error] .leap-dot { background: #ff2e88; }
.leap-status { color: #8d8d99; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.leap-body { border-top: 1px solid #2c2c35; padding: 8px; display: none; max-height: calc(100vh - 80px); overflow-y: auto; }
.leap-panel.shown { display: block; }
.leap-panel.open .leap-body { display: block; }
.leap-hands { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 6px; }
.leap-hand { background: #111115; border: 1px solid #2c2c35; border-radius: 4px; padding: 4px 6px; }
.leap-hand[data-mode=pinch], .leap-hand[data-mode=twoHand] { border-color: #00e5ff; }
.leap-hand[data-mode=grab], .leap-hand[data-mode=twist] { border-color: #ff2e88; }
.leap-hand[data-mode=open] { border-color: #39ff88; }
.leap-hand .fl { font-size: 9px; letter-spacing: .14em; color: #8d8d99; text-transform: uppercase; }
.leap-mode { font-family: Consolas, Menlo, monospace; color: #f2f2f5; }
.leap-last { font-family: Consolas, Menlo, monospace; font-size: 10px; color: #8d8d99; min-height: 14px; margin-bottom: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.leap-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin: 3px 0; }
.leap-row label { color: #b9b9c3; flex: 1; min-width: 0; }
.leap-panel select, .leap-panel input[type=text] { background: #111115; color: #cfcfd6; border: 1px solid #34343d; border-radius: 3px; padding: 2px 4px; font: inherit; font-size: 10px; max-width: 128px; }
.leap-panel input[type=text] { max-width: none; width: 100%; }
.leap-panel input[type=range] { width: 110px; accent-color: #00e5ff; }
.leap-panel input[type=checkbox] { accent-color: #00e5ff; }
.leap-sec { font-size: 9px; letter-spacing: .14em; color: #8d8d99; text-transform: uppercase; margin: 8px 0 3px; }
.leap-btns { display: flex; gap: 6px; margin-top: 8px; }
.leap-panel button { background: #2a2a32; color: #e8e8f5; border: 1px solid #3a3a45; border-radius: 3px; padding: 3px 8px; font: inherit; cursor: pointer; }
.leap-panel button.on { background: #0f3b2a; border-color: #39ff88; color: #39ff88; }
.leap-help { color: #6f6f7b; font-size: 10px; margin-top: 6px; }`;
    document.head.appendChild(st);
  }

  function buildPanel() {
    injectStyles();
    const el = document.createElement('div');
    el.className = 'leap-panel';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Leap Motion gesture control');
    document.body.appendChild(el);
    hud.el = el;
    renderPanel();
  }

  function renderPanel() {
    const el = hud.el, wasOpen = el.classList.contains('open');
    const gestureRows = Object.keys(G.GESTURES).map(g => `
      <div class="leap-row"><label for="leap-g-${g}">${G.GESTURES[g].label}</label>
        <select id="leap-g-${g}" data-leap-map="${g}">${optionList(G.GESTURES[g].kind, config.map[g])}</select></div>`).join('');
    el.innerHTML = `
      <div class="leap-head" data-leap=toggleOpen title="Show or hide Leap Motion settings">
        <span class="leap-dot"></span><b>Leap</b><span class="leap-status" data-leap=status></span><span aria-hidden="true">▴</span>
      </div>
      <div class="leap-body">
        <div class="leap-hands">
          <div class="leap-hand" data-leap-hand=left data-mode=gone><div class="fl">Left hand</div><span class="leap-mode">—</span></div>
          <div class="leap-hand" data-leap-hand=right data-mode=gone><div class="fl">Right hand</div><span class="leap-mode">—</span></div>
        </div>
        <div class="leap-last" data-leap=last></div>
        <button data-leap=enable class="${config.enabled ? 'on' : ''}">${config.enabled ? 'Gestures on' : 'Gestures off'}</button>
        <div class="leap-sec">Hands</div>
        <div class="leap-row"><label for="leap-hand-left">Left hand controls</label><select id="leap-hand-left" data-leap-deck=left>${deckOptions(config.hands.left)}</select></div>
        <div class="leap-row"><label for="leap-hand-right">Right hand controls</label><select id="leap-hand-right" data-leap-deck=right>${deckOptions(config.hands.right)}</select></div>
        <div class="leap-sec">Gestures</div>
        ${gestureRows}
        <div class="leap-sec">Feel</div>
        <div class="leap-row"><label for="leap-sens">Sensitivity</label><input id="leap-sens" type="range" min="0.25" max="3" step="0.05" value="${config.tuning.sensitivity}" data-leap-tune=sensitivity></div>
        <div class="leap-row"><label for="leap-swipe">Swipe speed needed</label><input id="leap-swipe" type="range" min="600" max="2200" step="50" value="${config.tuning.swipeSpeed}" data-leap-tune=swipeSpeed></div>
        <div class="leap-row"><label for="leap-inv">Reverse knob twist</label><input id="leap-inv" type="checkbox" ${config.tuning.invertTwist ? 'checked' : ''} data-leap-tune=invertTwist></div>
        <div class="leap-sec">Service address</div>
        <input type="text" aria-label="Leap service WebSocket address" value="${config.url.replace(/"/g, '&quot;')}" data-leap=url>
        <div class="leap-btns"><button data-leap=reset>Reset to defaults</button></div>
        <div class="leap-help">Pinch thumb and index to grab a fader, make a fist and twist for a knob, close and open a fist to play or pause. Needs the Leap / Ultraleap service running on this computer.</div>
      </div>`;
    if (wasOpen) el.classList.add('open');

    el.querySelector('[data-leap=toggleOpen]').addEventListener('click', () => el.classList.toggle('open'));
    el.querySelector('[data-leap=enable]').addEventListener('click', () => setEnabled(!config.enabled));
    el.querySelectorAll('[data-leap-deck]').forEach(s => s.addEventListener('change', () => { config.hands[s.dataset.leapDeck] = s.value; saveConfig(); }));
    el.querySelectorAll('[data-leap-map]').forEach(s => s.addEventListener('change', () => { config.map[s.dataset.leapMap] = s.value; saveConfig(); }));
    el.querySelectorAll('[data-leap-tune]').forEach(inp => inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', () => {
      config.tuning[inp.dataset.leapTune] = inp.type === 'checkbox' ? inp.checked : Number(inp.value);
      recognizer.setTuning(config.tuning); saveConfig();
    }));
    el.querySelector('[data-leap=url]').addEventListener('change', e => { config.url = e.target.value.trim() || DEFAULT_CONFIG.url; saveConfig(); connect(); });
    el.querySelector('[data-leap=reset]').addEventListener('click', () => {
      const enabled = config.enabled;
      config = JSON.parse(JSON.stringify(DEFAULT_CONFIG)); config.enabled = enabled;
      recognizer.setTuning(config.tuning); saveConfig(); renderPanel(); connect();
    });
    hud.setStatus(!config.enabled ? 'off' : ws && ws.readyState === 1 ? (performance.now() - lastFrameAt < 1000 ? 'tracking' : 'waiting') : 'offline');
  }

  // the on/off switch lives in the floating menu (dj_fab.js); the panel (gesture map, feel) opens from there too
  const listeners = [];
  function setEnabled(on) {
    config.enabled = !!on; saveConfig(); if (hud.el) renderPanel(); connect(); if (!config.enabled) disconnect();
    listeners.forEach(fn => { try { fn(config.enabled); } catch (e) {} });
  }
  function showPanel(on) { if (hud.el) { hud.el.classList.toggle('shown', on === undefined ? !hud.el.classList.contains('shown') : !!on); if (hud.el.classList.contains('shown')) hud.el.classList.add('open'); } return !!hud.el && hud.el.classList.contains('shown'); }

  // ---- boot once the desk markup is on the page ----
  let config = loadConfig();
  let deskRoot = null;
  recognizer.setTuning(config.tuning);

  function boot() {
    deskRoot = document.querySelector('#djRoot') || document.querySelector('.dj-desk');
    if (!deskRoot || hud.el) return !!deskRoot;
    buildPanel();
    if (config.enabled) connect();
    return true;
  }
  function start() {
    if (boot()) return;
    const mo = new MutationObserver(() => { if (boot()) mo.disconnect(); });
    mo.observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  // for testing and for other input code
  window.DJLeap = {
    ACTIONS, DEFAULT_CONFIG,
    get config() { return config; },
    feed(frame) { recognizer.update(frame).forEach(handleEvent); },
    connect, disconnect, setEnabled, showPanel,
    isEnabled() { return !!config.enabled; },
    onChange(fn) { listeners.push(fn); },
  };
})();
