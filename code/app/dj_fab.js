// One floating action button, bottom left of the page, for everything that used to float over the desk:
// Learn, Drills, Record, MIDI, Settings and the Leap Motion switch. It lives on <body>, so it is reachable
// from every view of the dashboard, not only from the deck section. The old buttons are still built by their
// own scripts (tutor.js, drills.js, the engine); they are hidden by CSS and this menu clicks them.
(function () {
  'use strict';
  const css = `
.dj-fab { position: fixed; left: 14px; bottom: 14px; z-index: 80; font: 12px/1.2 'Inter', system-ui, sans-serif; color: #dcdce3; }
.dj-fab-main { width: 48px; height: 48px; border-radius: 50%; border: 1px solid #0f0f13; cursor: pointer; display: grid; place-items: center; padding: 0; color: #dcdce3;
  background: linear-gradient(#3a3a44, #2a2a32); box-shadow: 0 4px 14px rgba(0,0,0,.7), inset 0 1px 0 rgba(255,255,255,.08); transition: transform .15s; }
.dj-fab-main:hover { background: linear-gradient(#464652, #30303a); }
.dj-fab-main:focus-visible, .dj-fab-item:focus-visible { outline: 2px solid #4da3ff; outline-offset: 2px; }
.dj-fab.open .dj-fab-main { transform: rotate(45deg); }
.dj-fab-main svg { width: 22px; height: 22px; }
.dj-fab-dot { position: absolute; right: 0; top: 0; width: 12px; height: 12px; border-radius: 50%; background: #e5484d; border: 2px solid #17171b; display: none; }
.dj-fab.recording .dj-fab-dot { display: block; animation: dj-fab-pulse 1s steps(2, jump-none) infinite; }
@keyframes dj-fab-pulse { 100% { opacity: .3; } }
@media (prefers-reduced-motion: reduce) { .dj-fab.recording .dj-fab-dot { animation: none; } .dj-fab-main { transition: none; } }
.dj-fab-menu { position: absolute; left: 0; bottom: 58px; min-width: 190px; padding: 6px; display: none; flex-direction: column; gap: 2px;
  background: #1b1b21; border: 1px solid #3c3c48; border-radius: 8px; box-shadow: 0 10px 30px rgba(0,0,0,.7); }
.dj-fab.open .dj-fab-menu { display: flex; }
.dj-fab-item { display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 10px; border: 0; border-radius: 5px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dj-fab-item:hover { background: #2a2a33; }
.dj-fab-item .ic { width: 18px; text-align: center; opacity: .85; }
.dj-fab-item .lb { flex: 1; }
.dj-fab-item.rec.is-recording { color: #fff; background: rgba(120,20,24,.7); font-variant-numeric: tabular-nums; }
.dj-fab-sw { width: 30px; height: 16px; border-radius: 8px; background: #3a3a44; position: relative; flex: none; transition: background .15s; }
.dj-fab-sw::after { content: ''; position: absolute; left: 2px; top: 2px; width: 12px; height: 12px; border-radius: 50%; background: #aaa; transition: left .15s, background .15s; }
.dj-fab-item[aria-checked=true] .dj-fab-sw { background: #0f5a3a; }
.dj-fab-item[aria-checked=true] .dj-fab-sw::after { left: 16px; background: #39ff88; }
.dj-fab-sep { height: 1px; background: #2e2e38; margin: 3px 4px; }
.dj-fab-item.sub { padding-left: 38px; font-size: 11px; color: #9a9aa6; }
`;
  const q = s => document.querySelector(s);
  const clickOrig = sel => { const b = q(sel); if (b) b.click(); };

  function build() {
    if (document.querySelector('.dj-fab')) return true;
    if (!q('.dj-desk')) return false;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const fab = document.createElement('div'); fab.className = 'dj-fab';
    fab.innerHTML = `
      <div class="dj-fab-menu" role="menu" aria-label="DJ tools">
        <button type="button" class="dj-fab-item" role="menuitem" data-fab="learn"><span class="ic">🎓</span><span class="lb">Learn</span></button>
        <button type="button" class="dj-fab-item" role="menuitem" data-fab="drills"><span class="ic">🎯</span><span class="lb">Drills</span></button>
        <button type="button" class="dj-fab-item rec" role="menuitem" data-fab="rec"><span class="ic">●</span><span class="lb" data-fab-reclabel>Record</span></button>
        <button type="button" class="dj-fab-item" role="menuitem" data-fab="midi"><span class="ic">🎛</span><span class="lb">MIDI &amp; mapping</span></button>
        <button type="button" class="dj-fab-item" role="menuitem" data-fab="settings"><span class="ic">⚙</span><span class="lb">Settings</span></button>
        <div class="dj-fab-sep"></div>
        <button type="button" class="dj-fab-item" role="menuitemcheckbox" aria-checked="false" data-fab="leap"><span class="ic">✋</span><span class="lb">Leap Motion</span><span class="dj-fab-sw"></span></button>
        <button type="button" class="dj-fab-item sub" role="menuitem" data-fab="leapset">Gesture settings…</button>
      </div>
      <button type="button" class="dj-fab-main" aria-haspopup="menu" aria-expanded="false" aria-label="DJ tools menu" title="Learn, Drills, Record, MIDI, Settings, Leap Motion">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11 5h2v14h-2zM5 11h14v2H5z"/></svg><span class="dj-fab-dot"></span>
      </button>`;
    document.body.appendChild(fab);
    const main = fab.querySelector('.dj-fab-main'), leapItem = fab.querySelector('[data-fab=leap]');
    const setOpen = on => { fab.classList.toggle('open', on); main.setAttribute('aria-expanded', on ? 'true' : 'false'); };
    main.addEventListener('click', e => { e.stopPropagation(); setOpen(!fab.classList.contains('open')); });
    document.addEventListener('click', e => { if (!fab.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && fab.classList.contains('open')) { setOpen(false); main.focus(); } });

    const act = {
      learn: () => clickOrig('.dj-desk .tutor-fab'),
      drills: () => clickOrig('.dj-desk .drills-fab'),
      rec: () => clickOrig('[data-role=recToggle]'),
      midi: () => clickOrig('[data-role=openMapping]'),
      settings: () => clickOrig('[data-role=openSettings]'),
      leapset: () => { if (window.DJLeap) window.DJLeap.showPanel(); },
    };
    fab.addEventListener('click', e => {
      const it = e.target.closest('[data-fab]'); if (!it) return;
      const k = it.dataset.fab;
      if (k === 'leap') { if (window.DJLeap) window.DJLeap.setEnabled(!window.DJLeap.isEnabled()); return; }  // switch: menu stays open
      setOpen(false);
      if (act[k]) act[k]();
    });

    // recording state mirrors the engine's own button (elapsed time, red while recording)
    const recItem = fab.querySelector('.rec'), recLabel = fab.querySelector('[data-fab-reclabel]');
    function syncRec() {
      const b = q('[data-role=recToggle]'); if (!b) return;
      const on = b.classList.contains('is-recording'), l = b.querySelector('[data-role=recLabel]');
      recItem.classList.toggle('is-recording', on); fab.classList.toggle('recording', on);
      recLabel.textContent = on || /saving/i.test(l ? l.textContent : '') ? (l ? l.textContent.replace(/^REC/, 'Stop rec') : 'Stop rec') : 'Record';
    }
    const rb = q('[data-role=recToggle]');
    if (rb) { new MutationObserver(syncRec).observe(rb, { attributes: true, childList: true, subtree: true, characterData: true }); syncRec(); }

    function syncLeap() { const on = !!(window.DJLeap && window.DJLeap.isEnabled()); leapItem.setAttribute('aria-checked', on ? 'true' : 'false'); }
    if (window.DJLeap) { window.DJLeap.onChange(syncLeap); syncLeap(); }
    window.DJFab = { open: () => setOpen(true), close: () => setOpen(false), isOpen: () => fab.classList.contains('open') };
    return true;
  }

  function start() {
    if (build()) return;
    const mo = new MutationObserver(() => { if (build()) mo.disconnect(); });
    mo.observe(document.body, { childList: true, subtree: true });
  }
  if (typeof document !== 'undefined') { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start(); }
})();
