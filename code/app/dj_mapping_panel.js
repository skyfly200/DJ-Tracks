/* Controllers & mapping panel for the DJ Desk.

   Opens from the "MIDI & mapping" button at the top of Settings. Lets the user connect MIDI, learn mappings by clicking a control on the desk
   and then moving a knob or pressing a button on any input source, and edit, export or import the mapping list.
   It works for any source that calls DJControls.input() (MIDI, the keyboard below, Leap Motion gestures).

   Also adds a small keyboard source: once a key is mapped, it drives its control (key:<code>, kind 'btn').
   Loaded after dj_engine.js; it hooks in when the desk markup is mounted. */
(function () {
  'use strict';
  const MODES = [
    ['absolute', 'Absolute', 'Knob or fader: the position sets the value'],
    ['relative', 'Relative', 'Endless encoder or jog wheel: each step nudges the value'],
    ['button', 'Button', 'Press to trigger, or to flip a toggle'],
    ['toggle-hold', 'Hold', 'A toggle that is on only while held'],
  ];
  const REL_STYLES = [['twos', "2's comp (1/127)"], ['offset64', 'Offset 64 (65/63)'], ['signbit', 'Sign bit (1/65)']];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // which control a desk element drives, for learn-by-clicking
  function controlIdFor(el, root) {
    if (!el || !root.contains(el)) return null;
    const knob = el.closest('.knob');
    if (knob) {
      const p = knob.dataset.p, fx = knob.dataset.fx;
      if (!fx) return p === 'monitor' || p === 'cueMix' ? 'mixer.' + p : null;
      if (['high', 'mid', 'low'].includes(p)) return `deck.${fx}.eq.${p}`;
      if (p === 'fx') return `deck.${fx}.fx.amount`;
      return `deck.${fx}.${p}`;
    }
    const sf = el.closest('.sqfader');
    if (sf) {
      const f = sf.dataset.for || '';
      if (f === 'xfader') return 'mixer.crossfader';
      if (f === 'master') return 'mixer.master';
      let m = f.match(/^vol([A-D])$/); if (m) return `deck.${m[1].toLowerCase()}.vol`;
      m = f.match(/^rate([A-D])$/); if (m) return `deck.${m[1].toLowerCase()}.tempo`;
      return null;
    }
    const fxSel = el.closest('select.fxType');
    if (fxSel) return `deck.${fxSel.dataset.fx}.fx.next`;
    const ms = el.closest('[data-ms]');
    if (ms) { const ch = ms.closest('.chan'); const m = ch && ch.className.match(/\bchan-([a-d])\b/); return m ? `deck.${m[1]}.${ms.dataset.ms}` : null; }
    const deckEl = el.closest('.deck[data-deck-id]');
    if (!deckEl) return null;
    const d = deckEl.dataset.deckId, P = `deck.${d}.`;
    const pad = el.closest('.pad');
    if (pad) return P + 'hotcue.' + pad.dataset.n;
    const stem = el.closest('[data-stem]');
    if (stem) return P + 'stem.' + stem.dataset.stem;
    const b = el.closest('[data-act]');
    if (!b) return null;
    const act = b.dataset.act;
    const map = {
      play: 'play', cuePoint: 'cuePoint', cue: 'pfl', sync: 'sync', keylock: 'keylock', tempoRange: 'tempoRange', hold: 'bend.up',
      loopIn: 'loop.in', loopOut: 'loop.out', loopToggle: 'loop.toggle', loopClear: 'loop.clear', loopHalve: 'loop.halve',
      loopDouble: 'loop.double', stems: 'stems', eject: 'eject',
    };
    if (act === 'nudge') return P + (Number(b.dataset.d) < 0 ? 'nudge.back' : 'nudge.fwd');
    if (act === 'loopBeat') return P + 'loop.beat.' + b.dataset.beats;
    if (act === 'beatJump') return P + (Number(b.dataset.beats) < 0 ? 'beatjump.back' : 'beatjump.fwd');
    return map[act] ? P + map[act] : null;
  }

  function mount(root) {
    const C = window.DJControls, MIDI = window.DJMidi;
    if (!C || root.querySelector('.dj-mapping')) return;
    const desk = root.closest('.dj-desk') || root;

    const dlg = document.createElement('dialog');
    dlg.className = 'dj-settings dj-mapping';
    dlg.innerHTML = `
      <div class="settings-head"><strong>Controllers &amp; mapping</strong><button data-m="close" aria-label="Close">×</button></div>
      <section class="map-sec">
        <div class="map-row"><span data-m="midiStatus" class="map-status">MIDI is off</span><button class="ghost" data-m="midiToggle">Connect MIDI</button></div>
        <div class="map-devices" data-m="devices"></div>
        <div class="map-last">Last input: <span data-m="last" class="mono">none yet</span></div>
      </section>
      <section class="map-sec">
        <div class="map-row">
          <button class="learn-btn" data-m="learn">Learn by clicking</button>
          <span class="hint">Click a control on the desk, then move or press the control you want on your controller.</span>
        </div>
        <div class="map-row">
          <select data-m="pick"></select><button class="ghost" data-m="learnPick">Learn</button>
        </div>
      </section>
      <section class="map-sec">
        <div class="map-row"><strong>Mappings</strong><span class="hint" data-m="count"></span></div>
        <div class="map-table-wrap"><table class="map-table"><thead><tr>
          <th>Input</th><th>Control</th><th>Mode</th><th>Shift</th><th title="Invert direction">Inv</th><th></th>
        </tr></thead><tbody data-m="rows"></tbody></table></div>
        <div class="map-row">
          <select data-m="preset"></select><button class="ghost" data-m="loadPreset">Load preset</button>
          <span class="hint">Replaces all mappings.</span>
        </div>
        <div class="map-row">
          <button class="ghost" data-m="export">Export</button>
          <label class="ghost file-btn">Import<input type="file" accept=".json,application/json" data-m="import" hidden></label>
          <button data-m="clear">Clear all</button>
        </div>
      </section>`;
    root.appendChild(dlg);
    const banner = document.createElement('div');
    banner.className = 'learn-banner';
    banner.hidden = true;
    banner.innerHTML = '<span class="lb-grip" title="Drag to move this box. Double-click to put it back over the mixer." aria-hidden="true">&#10303;</span><span class="lb-body"></span>';
    root.appendChild(banner);
    // the learn box floats over the middle of the mixer faders (clear of the crossfader); drag it anywhere, double-click the grip to reset
    const POS_KEY = 'djLearnBannerPos';
    const readPos = () => { try { const p = JSON.parse(localStorage.getItem(POS_KEY) || 'null'); return p && isFinite(p.x) && isFinite(p.y) ? p : null; } catch (e) { return null; } };
    const clampPos = (x, y) => {
      const w = banner.offsetWidth || 300, h = banner.offsetHeight || 40;
      return { x: Math.max(8, Math.min(x, window.innerWidth - w - 8)), y: Math.max(8, Math.min(y, window.innerHeight - h - 8)) };
    };
    const defaultPos = () => {
      const w = banner.offsetWidth || 300, h = banner.offsetHeight || 40;
      const mix = root.querySelector('.mix-grid') || root.querySelector('.mixer');
      const r = mix && mix.getBoundingClientRect();
      if (r && r.width) return { x: r.left + r.width / 2 - w / 2, y: r.top + r.height * 0.5 - h / 2 };
      return { x: window.innerWidth / 2 - w / 2, y: window.innerHeight / 3 };
    };
    const placeBanner = () => {
      if (banner.hidden) return;
      const p = readPos() || defaultPos(), c = clampPos(p.x, p.y);
      banner.style.left = c.x + 'px'; banner.style.top = c.y + 'px';
    };
    const grip = banner.querySelector('.lb-grip');
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      const r = banner.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      try { grip.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
      const move = ev => { const c = clampPos(ev.clientX - dx, ev.clientY - dy); banner.style.left = c.x + 'px'; banner.style.top = c.y + 'px'; };
      const up = () => {
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
        try { localStorage.setItem(POS_KEY, JSON.stringify({ x: parseFloat(banner.style.left) || 0, y: parseFloat(banner.style.top) || 0 })); } catch (err) { /* private mode */ }
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => { try { localStorage.removeItem(POS_KEY); } catch (err) { /* private mode */ } placeBanner(); });
    window.addEventListener('resize', placeBanner);
    const $ = k => dlg.querySelector(`[data-m=${k}]`);
    const labelOf = id => { const d = C.list().find(x => x.id === id); return d ? d.label : id; };

    // control picker grouped by deck / mixer
    function fillPicker() {
      const groups = {};
      C.list().forEach(d => { (groups[d.group] = groups[d.group] || []).push(d); });
      $('pick').innerHTML = '<option value="">Choose a control…</option>' + Object.entries(groups).map(([g, ds]) =>
        `<optgroup label="${esc(g)}">${ds.map(d => `<option value="${esc(d.id)}">${esc(d.label.replace(g + ' · ', ''))}</option>`).join('')}</optgroup>`).join('');
    }

    function renderRows() {
      const list = C.getMappings();
      $('count').textContent = list.length ? list.length + ' mapped' : 'Nothing mapped yet';
      $('rows').innerHTML = list.map(m => `
        <tr data-id="${esc(m.id)}">
          <td title="${esc(m.key)}">${esc(m.label || m.key)}</td>
          <td>${esc(labelOf(m.control))}</td>
          <td><select data-f="mode">${MODES.map(([v, l, t]) => `<option value="${v}" title="${t}"${m.mode === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
              ${m.mode === 'relative' ? `<select data-f="relStyle">${REL_STYLES.map(([v, l]) => `<option value="${v}"${(m.relStyle || 'twos') === v ? ' selected' : ''}>${l}</option>`).join('')}</select>` : ''}</td>
          <td><select data-f="shift">
                <option value=""${m.shift === undefined ? ' selected' : ''}>Any</option>
                <option value="1"${m.shift === true ? ' selected' : ''}>Shift</option>
                <option value="0"${m.shift === false ? ' selected' : ''}>No shift</option></select></td>
          <td><input type="checkbox" data-f="invert"${m.invert ? ' checked' : ''}></td>
          <td><button data-f="del" title="Remove">×</button></td>
        </tr>`).join('');
    }
    $('rows').addEventListener('change', e => {
      const tr = e.target.closest('tr'); if (!tr) return;
      const f = e.target.dataset.f, id = tr.dataset.id;
      if (f === 'mode') C.updateMapping(id, { mode: e.target.value });
      if (f === 'relStyle') C.updateMapping(id, { relStyle: e.target.value });
      if (f === 'invert') C.updateMapping(id, { invert: e.target.checked });
      if (f === 'shift') C.updateMapping(id, { shift: e.target.value === '' ? undefined : e.target.value === '1' });
    });
    $('rows').addEventListener('click', e => {
      if (e.target.dataset.f !== 'del') return;
      C.removeMapping(e.target.closest('tr').dataset.id);
    });
    C.on('mappings', renderRows);

    // ---- MIDI status ----
    function renderMidi(st) {
      st = st || (MIDI ? MIDI.state() : { supported: false });
      const btn = $('midiToggle');
      if (!st.supported) {
        $('midiStatus').textContent = 'This browser has no Web MIDI (use Chrome, Edge or Opera).';
        btn.hidden = true;
      } else {
        $('midiStatus').textContent = st.enabled ? (st.inputs.length ? 'MIDI on' : 'MIDI on, no controller found. Plug one in.') : 'MIDI is off';
        btn.textContent = st.enabled ? 'Disconnect' : 'Connect MIDI';
      }
      $('devices').innerHTML = (st.inputs || []).map(i => `<span class="chip">${esc(i.name)}</span>`).join('');
    }
    if (MIDI) MIDI.onChange(renderMidi);
    $('midiToggle').addEventListener('click', async () => {
      if (!MIDI) return;
      if (MIDI.state().enabled) { MIDI.disable(); return; }
      try { await MIDI.enable(); } catch (e) { $('midiStatus').textContent = 'Could not open MIDI: ' + e.message; }
    });
    C.on('input', (key, value, meta) => {
      const v = meta.kind === 'btn' ? (value ? 'down' : 'up') : meta.kind === 'rel' ? (value > 0 ? '+' : '') + value : Math.round(value * 127);
      $('last').textContent = (meta.label || key) + ' = ' + v + (meta.device ? ' (' + meta.device + ')' : '');
    });

    // ---- learn ----
    function setLearning(on) {
      C.learn(on);
      desk.classList.toggle('learning', on);
      banner.hidden = !on;
      if (on) { dlg.close(); showBanner(); }
    }
    function showBanner(extra) {
      const st = C.learnState();
      banner.querySelector('.lb-body').innerHTML = (extra ? `<span class="ok">${esc(extra)}</span> ` : '') +
        (st.target ? `Now move or press a control for <b>${esc(labelOf(st.target))}</b>.`
                   : 'Learn: click a control on the desk.') +
        ' <button data-m="done">Done</button>';
      banner.querySelector('[data-m=done]').addEventListener('click', () => { setLearning(false); openPanel(); });
      placeBanner();
    }
    C.on('learn', st => {
      desk.querySelectorAll('.learn-target').forEach(el => el.classList.remove('learn-target'));
      if (st.bound) showBanner('Mapped ' + labelOf(st.bound.control) + ' to ' + (st.bound.mapping.label || st.bound.key) + '.');
      else if (desk.classList.contains('learning')) showBanner();
    });
    // in learn mode a click on a desk control picks it instead of operating it
    const pickHandler = e => {
      if (!desk.classList.contains('learning') || banner.contains(e.target) || dlg.contains(e.target)) return;
      const id = controlIdFor(e.target, root);
      if (!id || !C.has(id)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.type !== 'pointerdown') return;
      desk.querySelectorAll('.learn-target').forEach(el => el.classList.remove('learn-target'));
      const el = e.target.closest('.knob, .sqfader, button, select, .pad');
      C.pickLearnTarget(id);
      if (el) el.classList.add('learn-target');
    };
    ['pointerdown', 'click', 'mousedown', 'dblclick', 'contextmenu'].forEach(t => root.addEventListener(t, pickHandler, true));
    $('learn').addEventListener('click', () => setLearning(true));
    $('learnPick').addEventListener('click', () => {
      const id = $('pick').value;
      if (!id) return;
      setLearning(true);
      C.pickLearnTarget(id);
    });

    // ---- import / export ----
    $('export').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ version: 1, mappings: C.getMappings() }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'dj-desk-mapping.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('import').addEventListener('change', async e => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        C.setMappings(Array.isArray(data) ? data : data.mappings);
      } catch (err) { $('count').textContent = 'That file is not a mapping export.'; }
      e.target.value = '';
    });
    $('clear').addEventListener('click', () => { if (C.getMappings().length) C.clearMappings(); });
    if (window.DJMidiPresets) {
      $('preset').innerHTML = '<option value="">Choose a preset…</option>' + window.DJMidiPresets.list().map(p =>
        `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('');
    }
    $('loadPreset').addEventListener('click', () => {
      const id = $('preset').value;
      if (!id || !window.DJMidiPresets) return;
      if (C.getMappings().length && !confirm('Replace all current mappings with this preset?')) return;
      C.setMappings(window.DJMidiPresets.mappingsFor(id));
    });
    $('close').addEventListener('click', () => dlg.close());

    function openPanel() { const st = root.querySelector('[data-role=settingsModal]'); if (st && st.open) st.close(); fillPicker(); renderRows(); renderMidi(); if (typeof dlg.showModal === 'function') dlg.showModal(); }
    const openBtn = root.querySelector('[data-role=openMapping]');
    if (openBtn) openBtn.addEventListener('click', openPanel);

    // ---- keyboard source: only mapped keys do anything; typing in fields is left alone ----
    const typing = t => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const down = new Set();
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && desk.classList.contains('learning')) { setLearning(false); return; }
      if (typing(e.target) || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const key = 'key:' + e.code;
      if (!C.learnState().target && !C.getMappings().some(m => m.key === key)) return;
      e.preventDefault();
      down.add(e.code);
      C.input(key, 1, { kind: 'btn', label: 'Key ' + (e.key.length === 1 ? e.key.toUpperCase() : e.code), source: 'keyboard' });
    });
    document.addEventListener('keyup', e => {
      if (!down.has(e.code)) return;
      down.delete(e.code);
      C.input('key:' + e.code, 0, { kind: 'btn', source: 'keyboard' });
    });
  }

  window.DJMappingPanel = { mount, controlIdFor };
  // the engine announces itself once the markup is in the page
  document.addEventListener('djdesk:ready', e => mount(e.detail.root));
})();
