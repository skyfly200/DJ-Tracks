/* DJ Desk keyboard shortcuts.

   One default key map for the main buttons, laid out so a key's ROW is the action and its COLUMN is the deck:
   the same finger position means the same thing on every deck. Keys are physical (KeyboardEvent.code), so the
   layout works on any keyboard language. Shift adds a second layer on the same keys.

   Every shortcut drives the same control the button does (DJControls press / release), so nothing else about
   the buttons changes. Keys with a Ctrl, Alt or Meta modifier are never used, so the browser's and Electron's
   own shortcuts keep working. Shortcuts can be changed or switched off in Settings; a key the user has mapped
   in the MIDI / mapping panel wins over a default.

   Works in the browser (window.DJKeys) and in Node (module.exports) so the key map can be unit tested. */
(function (global) {
  'use strict';
  const DECKS = ['a', 'b', 'c', 'd'];
  const STORAGE_KEY = 'djKeys';
  const codes = list => list.split(' ');

  // ---- default map -----------------------------------------------------------------------------------------
  // Per-deck actions: one row of four keys, left to right = deck A, B, C, D.
  const DECK_ACTIONS = [
    { key: 'play',     label: 'Play / pause',        control: 'play',           el: '[data-act=play]',      keys: codes('Digit1 Digit2 Digit3 Digit4') },
    { key: 'cue',      label: 'Cue (hold to preview)', control: 'cuePoint',     el: '[data-act=cuePoint]',  keys: codes('KeyQ KeyW KeyE KeyR') },
    { key: 'sync',     label: 'Sync tempo',          control: 'sync',           el: '[data-act=sync]',      keys: codes('KeyA KeyS KeyD KeyF') },
    { key: 'pfl',      label: 'Headphone cue (PFL)', control: 'pfl',            el: '[data-act=cue]',       keys: codes('KeyZ KeyX KeyC KeyV') },
    { key: 'hotcue1',  label: 'Hot cue 1',           control: 'hotcue.1',       el: '.pad[data-n="1"]',     keys: codes('Digit5 Digit6 Digit7 Digit8') },
    { key: 'hotcue2',  label: 'Hot cue 2',           control: 'hotcue.2',       el: '.pad[data-n="2"]',     keys: codes('KeyT KeyY KeyU KeyI') },
    { key: 'hotcue3',  label: 'Hot cue 3',           control: 'hotcue.3',       el: '.pad[data-n="3"]',     keys: codes('KeyG KeyH KeyJ KeyK') },
    { key: 'hotcue4',  label: 'Hot cue 4',           control: 'hotcue.4',       el: '.pad[data-n="4"]',     keys: codes('KeyB KeyN KeyM Comma') },
    // Shift layer, same columns
    { key: 'autoSync', label: 'Auto beat match',     control: 'autoSync',       el: '[data-act=autoSync]',  keys: codes('Digit1 Digit2 Digit3 Digit4'), shift: true },
    { key: 'stems',    label: 'Stems on / off',      control: 'stems',          el: '[data-act=stems]',     keys: codes('KeyQ KeyW KeyE KeyR'), shift: true },
    { key: 'master',   label: 'Sync master',         click: '[data-act=master]', el: '[data-act=master]',   keys: codes('KeyA KeyS KeyD KeyF'), shift: true },
    { key: 'keylock',  label: 'Key lock',            control: 'keylock',        el: '[data-act=keylock]',   keys: codes('KeyZ KeyX KeyC KeyV'), shift: true },
    { key: 'loopToggle', label: 'Loop on / off',     control: 'loop.toggle',    el: '[data-act=loopToggle]', keys: codes('Digit5 Digit6 Digit7 Digit8'), shift: true },
    { key: 'loopIn',   label: 'Loop in',             control: 'loop.in',        el: '[data-act=loopIn]',    keys: codes('KeyT KeyY KeyU KeyI'), shift: true },
    { key: 'loopOut',  label: 'Loop out',            control: 'loop.out',       el: '[data-act=loopOut]',   keys: codes('KeyG KeyH KeyJ KeyK'), shift: true },
    { key: 'loopClear', label: 'Loop clear',         control: 'loop.clear',     el: '[data-act=loopClear]', keys: codes('KeyB KeyN KeyM Comma'), shift: true },
  ];

  // Desk-wide actions. 'click' presses a button; 'step' nudges a range control; 'control' presses a control.
  const GLOBAL_ACTIONS = [
    { key: 'xfLeft',   label: 'Crossfader toward A', step: { control: 'mixer.crossfader', delta: -0.1 }, el: '[data-for=xfader]', combo: 'BracketLeft' },
    { key: 'xfRight',  label: 'Crossfader toward B', step: { control: 'mixer.crossfader', delta: 0.1 },  el: '[data-for=xfader]', combo: 'BracketRight' },
    { key: 'xfCenter', label: 'Crossfader to center', control: 'mixer.crossfader', el: '[data-for=xfader]', combo: 'Backslash' },
    { key: 'masterDown', label: 'Master volume down 1 dB', step: { control: 'mixer.master', delta: -1 }, el: '[data-for=master]', combo: 'Minus' },
    { key: 'masterUp', label: 'Master volume up 1 dB',   step: { control: 'mixer.master', delta: 1 },  el: '[data-for=master]', combo: 'Equal' },
    { key: 'rec',      label: 'Record on / off',     click: '[data-role=recToggle]',   el: '[data-role=recToggle]',   combo: 'Backquote' },
    { key: 'midi',     label: 'MIDI and mapping panel', click: '[data-role=openMapping]',  el: '[data-role=openMapping]',  combo: 'Quote' },
    { key: 'settings', label: 'Settings',            click: '[data-role=openSettings]', el: '[data-role=openSettings]', combo: 'Semicolon' },
    { key: 'help',     label: 'Show this shortcut list', action: 'help', combo: 'Shift+Slash' },
  ];

  function defaults() {
    const out = [];
    DECK_ACTIONS.forEach(a => DECKS.forEach((d, i) => {
      const b = { id: 'deck.' + d + '.' + a.key, action: a.key, label: a.label, group: 'Deck ' + d.toUpperCase(), deck: d,
                  combo: (a.shift ? 'Shift+' : '') + a.keys[i], el: a.el };
      if (a.control) b.control = 'deck.' + d + '.' + a.control;
      if (a.click) b.click = a.click;
      out.push(b);
    }));
    GLOBAL_ACTIONS.forEach(a => out.push(Object.assign({ id: 'desk.' + a.key, action: a.key, group: 'Desk' }, a, { key: undefined })));
    out.forEach(b => { delete b.key; });
    return out;
  }

  // ---- combos ----------------------------------------------------------------------------------------------
  // A combo is KeyboardEvent.code, optionally prefixed with 'Shift+'. Ctrl / Alt / Meta are never part of one.
  const RESERVED = new RegExp('^(Escape|Tab|Space|Enter|NumpadEnter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|' +
    'Arrow(Up|Down|Left|Right)|F\\d{1,2}|CapsLock|NumLock|ScrollLock|Pause|PrintScreen|ContextMenu|' +
    '(Shift|Control|Alt|Meta|OS)(Left|Right))$');

  function comboFromEvent(e) { return (e.shiftKey ? 'Shift+' : '') + e.code; }
  function splitCombo(combo) { return combo.indexOf('Shift+') === 0 ? { shift: true, code: combo.slice(6) } : { shift: false, code: combo }; }
  function isReserved(combo) { return RESERVED.test(splitCombo(combo).code); }
  const NAMES = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", Backquote: '`', Minus: '-', Equal: '=',
    BracketLeft: '[', BracketRight: ']', Backslash: '\\', IntlBackslash: '\\' };
  function comboLabel(combo) {
    if (!combo) return 'None';
    const { shift, code } = splitCombo(combo);
    let name = NAMES[code];
    if (!name) name = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : /^Numpad/.test(code) ? 'Num ' + code.slice(6) : code;
    return (shift ? 'Shift+' : '') + name;
  }

  // ---- user settings: { on, overrides: { bindingId: combo | null } } ----------------------------------------
  function loadState(storage) {
    const s = { on: true, overrides: {} };
    try {
      const raw = storage && JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        if (raw.on === false) s.on = false;
        if (raw.overrides && typeof raw.overrides === 'object') {
          Object.keys(raw.overrides).forEach(id => {
            const v = raw.overrides[id];
            if (v === null || (typeof v === 'string' && v && !isReserved(v))) s.overrides[id] = v;
          });
        }
      }
    } catch (e) { /* unreadable settings: fall back to defaults */ }
    return s;
  }
  function saveState(storage, s) { try { if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch (e) {} }

  // the combo a binding uses now (an override of null means "no key")
  function comboOf(b, overrides) { return overrides && Object.prototype.hasOwnProperty.call(overrides, b.id) ? overrides[b.id] : b.combo; }

  // combo -> [binding ids using it]; anything with more than one id is a clash
  function clashes(bindings, overrides) {
    const by = {};
    bindings.forEach(b => { const c = comboOf(b, overrides); if (c) (by[c] = by[c] || []).push(b.id); });
    return Object.keys(by).filter(c => by[c].length > 1).map(c => ({ combo: c, ids: by[c] }));
  }

  // Try to give binding `id` a new combo (or null to unbind). Never lets two actions share a key.
  function rebind(bindings, overrides, id, combo) {
    if (!bindings.some(b => b.id === id)) return { ok: false, error: 'Unknown shortcut.' };
    if (combo && isReserved(combo)) return { ok: false, error: comboLabel(combo) + ' is kept for the browser and for moving around the page.' };
    if (combo) {
      const other = bindings.find(b => b.id !== id && comboOf(b, overrides) === combo);
      if (other) return { ok: false, error: comboLabel(combo) + ' is already used by ' + other.group + ' · ' + other.label + '.', conflict: other.id };
    }
    const next = Object.assign({}, overrides);
    const def = bindings.find(b => b.id === id).combo;
    if (combo === def) delete next[id]; else next[id] = combo;
    return { ok: true, overrides: next };
  }

  // ---- runtime ---------------------------------------------------------------------------------------------
  const typing = t => !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''));
  const shown = el => !el || typeof el.getClientRects !== 'function' || el.getClientRects().length > 0;

  function create(opts) {
    const C = opts.controls, root = opts.root, doc = opts.document || null, storage = opts.storage || null;
    const bindings = defaults();
    let state = loadState(storage);
    let capturing = false;
    const held = new Map();                        // key code -> binding pressed, so release reaches the same control
    const listeners = [];
    const emit = () => listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });

    const byCombo = () => {
      const m = new Map();
      bindings.forEach(b => { const c = comboOf(b, state.overrides); if (c) m.set(c, b); });
      return m;
    };
    const scoped = (b, sel) => (b.deck ? '#deck' + b.deck.toUpperCase() + ' ' : '') + sel;
    const userMapped = code => !!(C && C.getMappings && C.getMappings().some(m => m.key === 'key:' + code));
    const learning = () => !!(C && C.learnState && C.learnState().target);

    function run(b, e) {
      if (b.action === 'help') { if (opts.onHelp) opts.onHelp(); return; }
      if (b.step) { C.set(b.step.control, C.get(b.step.control) + b.step.delta); return; }
      if (b.control) { C.press(b.control); held.set(e.code, b); return; }
      if (b.click) { const el = root.querySelector(scoped(b, b.click)); if (el && !el.disabled) el.click(); }
    }

    function onKeyDown(e) {
      if (!state.on || capturing || e.isComposing) return false;
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      const b = byCombo().get(comboFromEvent(e));
      if (!b) return false;
      if (typing(e.target) || !shown(root)) return false;
      if (doc && doc.querySelector && doc.querySelector('dialog[open]')) return false;
      if (learning() || userMapped(e.code)) return false;       // the mapping panel owns this key
      if (b.deck && !shown(root.querySelector('#deck' + b.deck.toUpperCase()))) return false;   // deck hidden in 2-deck mode
      e.preventDefault();
      if (e.repeat && !b.step) return true;                      // holding a key presses once; only steps repeat
      run(b, e);
      return true;
    }
    function onKeyUp(e) {
      const b = held.get(e.code);
      if (!b) return false;
      held.delete(e.code);
      if (C.release) C.release(b.control);
      return true;
    }
    function releaseAll() { held.forEach(b => { try { C.release(b.control); } catch (err) {} }); held.clear(); }

    // ---- tooltips: append the key to each button's title ----
    function decorate() {
      const groups = new Map();                   // element -> labels
      bindings.forEach(b => {
        const c = comboOf(b, state.overrides);
        if (!b.el) return;
        root.querySelectorAll(scoped(b, b.el)).forEach(el => {
          const list = groups.get(el) || []; groups.set(el, list);
          if (c && state.on) list.push(comboLabel(c));
        });
      });
      groups.forEach((labels, el) => {
        let base = el.title || '';
        const old = el.dataset.keySuffix;
        if (old && base.endsWith(old)) base = base.slice(0, base.length - old.length);
        const suffix = labels.length ? ' [' + labels.join(' / ') + ']' : '';
        if (suffix === old && el.title === base + suffix) return;
        el.dataset.keySuffix = suffix;
        el.title = base + suffix;
      });
    }

    return {
      bindings, DECKS,
      get on() { return state.on; },
      get overrides() { return Object.assign({}, state.overrides); },
      comboFor: b => comboOf(typeof b === 'string' ? bindings.find(x => x.id === b) : b, state.overrides),
      clashes: () => clashes(bindings, state.overrides),
      setOn(v) { state.on = !!v; if (!state.on) releaseAll(); saveState(storage, state); decorate(); emit(); },
      rebind(id, combo) {
        const r = rebind(bindings, state.overrides, id, combo);
        if (r.ok) { state.overrides = r.overrides; saveState(storage, state); decorate(); emit(); }
        return r;
      },
      reset() { state.overrides = {}; state.on = true; saveState(storage, state); decorate(); emit(); },
      setCapturing(v) { capturing = !!v; },
      onKeyDown, onKeyUp, releaseAll, decorate,
      onChange(fn) { listeners.push(fn); },
    };
  }

  // ---- browser wiring: settings section, tooltips, key listeners --------------------------------------------
  function mount(root) {
    if (!root || root.dataset.keysMounted) return;
    root.dataset.keysMounted = '1';
    const K = create({
      controls: global.DJControls, root, document, storage: (() => { try { return global.localStorage; } catch (e) { return null; } })(),
      onHelp: () => {
        const open = root.querySelector('[data-role=openSettings]'); if (open) open.click();
        const sec = root.querySelector('[data-role=keysSection]'); if (sec) sec.scrollIntoView({ block: 'start' });
      },
    });
    global.DJKeysState = K;

    document.addEventListener('keydown', K.onKeyDown);
    document.addEventListener('keyup', K.onKeyUp);
    global.addEventListener('blur', K.releaseAll);

    // keep the tooltips right while the engine rebuilds hot cue pads and rewrites titles
    let queued = false;
    const again = () => { if (queued) return; queued = true; Promise.resolve().then(() => { queued = false; K.decorate(); }); };
    new MutationObserver(again).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['title'] });
    K.decorate();

    // ---- settings section ----
    const sec = root.querySelector('[data-role=keysSection]');
    if (!sec) return;
    const onBox = sec.querySelector('[data-role=keysOn]');
    const list = sec.querySelector('[data-role=keysList]');
    const hint = sec.querySelector('[data-role=keysHint]');
    const HINT = 'Click a key to change it, then press the new key. Backspace removes it, Esc cancels. Hold Shift while pressing to use the Shift layer.';
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const keyBtn = id => {
      const b = K.bindings.find(x => x.id === id), c = K.comboFor(b);
      const changed = c !== b.combo ? ' changed' : '';
      return '<button type="button" class="keycap' + changed + (c ? '' : ' none') + '" data-bind="' + id + '" title="Change the key for ' + esc(b.group + ' · ' + b.label) + '">' + esc(comboLabel(c)) + '</button>';
    };
    function render() {
      const perDeck = [], seen = new Set();
      K.bindings.filter(b => b.deck).forEach(b => { if (!seen.has(b.action)) { seen.add(b.action); perDeck.push(b); } });
      let h = '<table class="keys-table"><thead><tr><th>Per deck</th>' + K.DECKS.map(d => '<th>' + d.toUpperCase() + '</th>').join('') + '</tr></thead><tbody>';
      perDeck.forEach(b => {
        h += '<tr><td>' + esc(b.label) + '</td>' + K.DECKS.map(d => '<td>' + keyBtn('deck.' + d + '.' + b.action) + '</td>').join('') + '</tr>';
      });
      h += '</tbody></table><table class="keys-table desk"><thead><tr><th colspan="2">Whole desk</th></tr></thead><tbody>';
      K.bindings.filter(b => !b.deck).forEach(b => { h += '<tr><td>' + esc(b.label) + '</td><td>' + keyBtn(b.id) + '</td></tr>'; });
      list.innerHTML = h + '</tbody></table>';
      onBox.checked = K.on;
      sec.classList.toggle('off', !K.on);
    }
    K.onChange(render);
    render();
    onBox.addEventListener('change', () => K.setOn(onBox.checked));
    sec.querySelector('[data-role=keysReset]').addEventListener('click', () => { K.reset(); hint.textContent = 'Shortcuts are back to the defaults.'; });
    const resetAll = root.querySelector('[data-role=resetSettings]');
    if (resetAll) resetAll.addEventListener('click', () => K.reset());

    // click a key, press the new one
    list.addEventListener('click', e => {
      const btn = e.target.closest('[data-bind]'); if (!btn) return;
      const id = btn.dataset.bind;
      K.setCapturing(true);
      btn.classList.add('listening'); btn.textContent = 'Press a key…';
      hint.textContent = 'Press the new key for ' + K.bindings.find(b => b.id === id).label + '.';
      const finish = msg => { document.removeEventListener('keydown', cap, true); K.setCapturing(false); render(); hint.textContent = msg || HINT; };
      function cap(ev) {
        if (/^(Shift|Control|Alt|Meta|OS)(Left|Right)$/.test(ev.code)) return;     // wait for the real key
        ev.preventDefault(); ev.stopPropagation();
        if (ev.code === 'Escape') return finish();
        if (ev.ctrlKey || ev.altKey || ev.metaKey) return finish('Ctrl, Alt and Cmd combinations are left to the browser. Pick a plain key or Shift + key.');
        const r = K.rebind(id, ev.code === 'Backspace' ? null : comboFromEvent(ev));
        finish(r.ok ? '' : r.error);
      }
      document.addEventListener('keydown', cap, true);
      btn.addEventListener('blur', () => finish(), { once: true });
    });
  }

  const api = { DECKS, DECK_ACTIONS, GLOBAL_ACTIONS, defaults, comboFromEvent, comboLabel, isReserved, splitCombo,
                loadState, saveState, comboOf, clashes, rebind, create, STORAGE_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') {
    global.DJKeysLib = api;
    document.addEventListener('djdesk:ready', e => mount(e.detail.root));
  }
})(typeof window !== 'undefined' ? window : globalThis);
