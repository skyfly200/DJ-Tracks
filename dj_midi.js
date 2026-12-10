/* MIDI preset for the DJ Desk, built for the Korg nanoKONTROL Studio.
   Uses the Web MIDI API (Chrome or Edge). The layout is in midi/korg_nanokontrol_studio.json.
   Control numbers are not known in advance: press "Learn" in the MIDI panel and move each control when asked.
   Mappings are saved in this browser (localStorage). Call initDjMidi(container) after initDjDesk. */
(function () {
  const PRESET_URL = 'midi/korg_nanokontrol_studio.json';
  const STORE_KEY = 'djMidiMap:korg-nanokontrol-studio';
  const CONTINUOUS = /^(vol|tempo|eq_high|eq_mid|eq_low|fx|crossfader|master|monitor)/;

  let root = null, preset = null, access = null, port = null;
  let learned = {};            // role -> "kind:channel:number"
  let bank = 0;                // 0 = decks A/B, 1 = decks C/D (4-deck mode only)
  let learnIndex = -1;         // index into preset.controls while learning, -1 when idle
  let panel = {};

  const $ = (sel, r) => (r || root).querySelector(sel);
  const deckPanel = id => root.querySelector('#deck' + id.toUpperCase());

  function loadLearned() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch (e) { return {}; } }
  function saveLearned() { try { localStorage.setItem(STORE_KEY, JSON.stringify(learned)); } catch (e) {} }

  // role -> "kind:channel:number": the preset's default CC numbers, overridden by anything learned
  function currentMap() {
    const m = {};
    if (preset) preset.controls.forEach(c => { if (c.cc != null) m[c.role] = keyOf('cc', preset.default_channel || 0, c.cc); });
    return Object.assign(m, learned);
  }

  function fourDeck() { const s = $('[data-role=deckCount]'); return !!s && s.value === '4'; }
  function pair() { return fourDeck() && bank === 1 ? { left: 'c', right: 'd' } : { left: 'a', right: 'b' }; }
  function deckFor(side) { return pair()[side]; }

  // parse "eq_high_left" -> { base: "eq_high", side: "left" }; "master" -> { base: "master", side: null }
  function parseRole(role) {
    const m = role.match(/^(.*)_(left|right)$/);
    return m ? { base: m[1], side: m[2] } : { base: role, side: null };
  }

  function scale(v, lo, hi) { return lo + v * (hi - lo); }      // v in 0..1

  function setInput(sel, v) {          // hidden range inputs: set value, then fire input so the desk reacts
    const inp = $(sel); if (!inp) return;
    inp.value = scale(v, Number(inp.min), Number(inp.max));
    inp.dispatchEvent(new Event('input'));
  }
  function setKnob(deck, name, v) {    // knobs have no input element; the engine exposes _set on each knob
    const k = root.querySelector(`.knob[data-fx="${deck}"][data-p="${name}"]`) || root.querySelector(`.knob[data-p="${name}"]`);
    if (k && k._set) k._set(scale(v, Number(k.dataset.min), Number(k.dataset.max)), true);
  }
  function click(deck, sel) { const d = deckPanel(deck); const el = d && d.querySelector(sel); if (el) el.click(); }

  function setBank(n) {
    if (!fourDeck()) { bank = 0; } else { bank = n ? 1 : 0; }
    refreshPanel();
  }

  // role handlers. v is 0..1 for continuous controls, undefined for buttons
  function act(role, v) {
    const { base, side } = parseRole(role);
    const deck = side ? deckFor(side) : null;
    const U = deck ? deck.toUpperCase() : '';
    switch (base) {
      case 'vol':          return setInput(`[data-role=vol${U}]`, v);
      case 'tempo':        return setInput(`[data-role=rate${U}]`, v);
      case 'eq_high':      return setKnob(deck, 'high', v);
      case 'eq_mid':       return setKnob(deck, 'mid', v);
      case 'eq_low':       return setKnob(deck, 'low', v);
      case 'fx':           return setKnob(deck, 'fx', v);
      case 'crossfader':   return setInput('[data-role=xfader]', v);
      case 'master':       return setInput('[data-role=master]', v);
      case 'monitor':      return setKnob(null, 'monitor', v);
      case 'cue':          return click(deck, '[data-act=cue]');
      case 'sync':         return click(deck, '[data-act=sync]');
      case 'play':         return click(deck, '[data-act=play]');
      case 'loop_toggle':  return click(deck, '[data-act=loopToggle]');
      case 'loop_in':      return click(deck, '[data-act=loopIn]');
      case 'loop_out':     return click(deck, '[data-act=loopOut]');
      case 'loop_clear':   return click(deck, '[data-act=loopClear]');
      case 'loop_beat4':   return click(deck, '[data-act=loopBeat][data-beats="4"]');
      case 'nudge_back':   return click(deck, '[data-act=nudge][data-d="-0.03"]');
      case 'nudge_fwd':    return click(deck, '[data-act=nudge][data-d="0.03"]');
      case 'bank_prev':    return fourDeck() && setBank(0);
      case 'bank_next':    return fourDeck() && setBank(1);
    }
    const pad = base.match(/^pad(\d)$/);
    if (pad) return click(deck, `.pad[data-n="${pad[1]}"]`);
  }

  function keyOf(kind, ch, num) { return `${kind}:${ch}:${num}`; }

  function onMidi(e) {
    const [status, num, val] = e.data;
    const type = status & 0xf0, ch = status & 0x0f;
    let kind;
    if (type === 0xb0) kind = 'cc';
    else if (type === 0x90 && val > 0) kind = 'note';
    else if (type === 0x80 || (type === 0x90 && val === 0)) kind = 'release';
    else return;
    if (kind === 'release') return;
    const key = keyOf(kind === 'cc' ? 'cc' : 'note', ch, num);

    if (learnIndex >= 0) {
      const role = preset.controls[learnIndex].role;
      const map = currentMap();
      const taken = Object.keys(map).find(r => r !== role && map[r] === key);
      if (taken || (kind === 'cc' && val === 0 && !CONTINUOUS.test(role))) return;
      learned[role] = key; saveLearned();
      learnIndex = nextUnlearned(learnIndex);
      refreshPanel();
      return;
    }

    const map = currentMap();
    const role = Object.keys(map).find(r => map[r] === key);
    if (!role) return;
    if (CONTINUOUS.test(role)) act(role, val / 127);
    else if (val >= 64 || kind === 'note') act(role);
  }

  function nextUnlearned(from) {
    const map = currentMap();
    for (let i = from + 1; i < preset.controls.length; i++) if (!map[preset.controls[i].role]) return i;
    return -1;
  }

  function findInput() {
    if (!access || !preset) return null;
    const re = new RegExp(preset.device_match, 'i');
    let found = null;
    access.inputs.forEach(inp => { if (!found && re.test(inp.name || '')) found = inp; });
    return found;
  }

  function connect() {
    const inp = findInput();
    if (port && port !== inp) port.onmidimessage = null;
    port = inp;
    if (port) port.onmidimessage = onMidi;
    refreshPanel();
  }

  // ---- panel: status, bank, learn controls ----
  function buildPanel() {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:50;width:290px;padding:10px 12px;border-radius:10px;' +
      'background:#12121c;border:1px solid #2a2a40;color:#e8e8f5;font:12px/1.4 Inter,system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.5)';
    box.innerHTML = '<div style="font-weight:600;margin-bottom:4px">MIDI · Korg nanoKONTROL Studio</div>' +
      '<div style="opacity:.6;font-size:11px">Default layout: Kontrol Editor CC map (not yet checked on hardware)</div>' +
      '<div data-m="status" style="opacity:.85"></div>' +
      '<div data-m="bank" style="margin-top:4px"></div>' +
      '<div data-m="learn" style="margin-top:6px;min-height:16px;color:#39ff88"></div>' +
      '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">' +
      '<button data-m="learnBtn">Learn</button><button data-m="skip" disabled>Skip</button>' +
      '<button data-m="stop" disabled>Stop</button><button data-m="forget">Forget mapping</button></div>';
    box.querySelectorAll('button').forEach(b => { b.style.cssText = 'font:inherit;padding:3px 8px;border-radius:6px;border:1px solid #3a3a55;background:#1c1c2c;color:#e8e8f5;cursor:pointer'; });
    panel = {
      box,
      status: box.querySelector('[data-m=status]'), bank: box.querySelector('[data-m=bank]'),
      learn: box.querySelector('[data-m=learn]'), learnBtn: box.querySelector('[data-m=learnBtn]'),
      skip: box.querySelector('[data-m=skip]'), stop: box.querySelector('[data-m=stop]'),
    };
    panel.learnBtn.addEventListener('click', () => { learnIndex = nextUnlearned(-1); if (learnIndex < 0) learnIndex = 0; refreshPanel(); });
    panel.skip.addEventListener('click', () => { learnIndex = nextUnlearned(learnIndex); refreshPanel(); });
    panel.stop.addEventListener('click', () => { learnIndex = -1; refreshPanel(); });
    box.querySelector('[data-m=forget]').addEventListener('click', () => {
      if (!confirm('Forget learned overrides and go back to the default layout?')) return;
      learned = {}; learnIndex = -1; saveLearned(); refreshPanel();
    });
    root.appendChild(box);
  }

  function refreshPanel() {
    if (!panel.box || !preset) return;
    const map = currentMap();
    const total = preset.controls.length, done = preset.controls.filter(c => map[c.role]).length;
    if (!access) panel.status.textContent = navigator.requestMIDIAccess ? 'Waiting for MIDI access…' : 'Web MIDI is not available in this browser. Use Chrome or Edge.';
    else if (!port) panel.status.textContent = 'Controller not found. Connect the nanoKONTROL Studio, then reload.';
    else panel.status.textContent = `Connected: ${port.name} · mapped ${done} of ${total}`;
    const p = pair();
    panel.bank.textContent = fourDeck() ? `Bank ${bank + 1}: decks ${p.left.toUpperCase()} (left) and ${p.right.toUpperCase()} (right). TRACK ◀ ▶ switches bank.`
                                        : `Decks A (left) and B (right). Set the deck count to 4 for the second bank.`;
    const learning = learnIndex >= 0;
    panel.learn.textContent = learning ? `Move: ${preset.controls[learnIndex].label}` : (done === total ? 'All controls mapped.' : '');
    panel.learnBtn.textContent = learning ? 'Restart' : 'Learn';
    panel.skip.disabled = !learning; panel.stop.disabled = !learning;
  }

  async function init(container) {
    if (!container || root) return;
    root = container.querySelector('#djRoot') || container;
    learned = loadLearned();
    try {
      const r = await fetch(PRESET_URL, { cache: 'no-store' });
      preset = await r.json();
    } catch (e) { preset = null; }
    if (!preset) return;
    buildPanel();
    const countSel = $('[data-role=deckCount]');
    if (countSel) countSel.addEventListener('change', () => { bank = fourDeck() ? bank : 0; refreshPanel(); });
    if (!navigator.requestMIDIAccess) { refreshPanel(); return; }
    try {
      access = await navigator.requestMIDIAccess({ sysex: false });
    } catch (e) { access = null; }
    if (access) access.onstatechange = connect;
    connect();
    refreshPanel();
  }

  window.initDjMidi = init;
})();
