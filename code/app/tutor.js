/* DJ Tutor: guided, scripted lessons that watch the desk and move on when you have done each step.

   Two parts:
     the core (createSession, evalCond, snapshot helpers) is plain logic that also runs in Node, so it is unit tested;
     the panel (mount) is the on-screen guide. It only reads the desk (window.djDecks, DJControls) and listens for
     button clicks, so it never changes the audio. Lessons live in tutor_lessons.js as data.

   How it knows a step is done: every 250 ms it takes a snapshot { decks, ctl } of the decks and the controls the
   lesson uses, and checks the step's condition against it. Button presses cannot be seen in a snapshot, so the panel
   also records "did" events: clicks on [data-act] buttons and pads, and DJControls changes (MIDI, keyboard, Leap). */
(function (global) {
  'use strict';
  const DECK_IDS = ['a', 'b', 'c', 'd'];

  // ---- conditions ----
  function compare(op, a, b) {
    switch (op) {
      case '<': return a < b;
      case '<=': return a <= b;
      case '>': return a > b;
      case '>=': return a >= b;
      case 'abs<': return Math.abs(a) < b;
      case '==': return a === b;
      default: return false;
    }
  }

  // did-keys look like "a:loopToggle" (a click) or "a:loop.toggle" (a control id without its "deck.a." prefix).
  // A condition's act matches a key exactly, or as a prefix before a dot, so "pad" matches "pad" and "hotcue" matches "hotcue.2".
  function didMatch(did, deck, acts) {
    const list = Array.isArray(acts) ? acts : [acts];
    for (const key of did) {
      const i = key.indexOf(':');
      const d = key.slice(0, i), a = key.slice(i + 1);
      if (deck && deck !== 'any' && d !== deck) continue;
      if (list.some(x => a === x || a.startsWith(x + '.'))) return true;
    }
    return false;
  }

  // ctx = { snap, start, did }: the current snapshot, the snapshot when the step began, and the did-keys since then
  function evalCond(c, ctx) {
    if (!c) return false;
    const snap = ctx.snap || { decks: {}, ctl: {} };
    switch (c.type) {
      case 'all': return (c.all || []).every(x => evalCond(x, ctx));
      case 'any': return (c.any || []).some(x => evalCond(x, ctx));
      case 'not': return !evalCond(c.not, ctx);
      case 'visible': { const d = snap.decks[c.deck]; return !!(d && d.visible); }
      case 'loaded': { const d = snap.decks[c.deck]; return !!(d && d.file); }
      case 'playing': { const d = snap.decks[c.deck]; return !!d && !!d.playing === (c.value !== false) && (c.value === false || !!d.file); }
      case 'ctl': { const v = snap.ctl[c.id]; return typeof v === 'number' && compare(c.op || '==', v, c.value); }
      case 'moved': {
        const v = snap.ctl[c.id], s = ctx.start && ctx.start.ctl ? ctx.start.ctl[c.id] : undefined;
        return typeof v === 'number' && typeof s === 'number' && Math.abs(v - s) >= (c.by == null ? 0.05 : c.by);
      }
      case 'tempoMatch': {
        const a = snap.decks[c.a], b = snap.decks[c.b];
        return !!(a && b && a.bpm > 0 && b.bpm > 0 && Math.abs(a.bpm - b.bpm) <= (c.within == null ? 1 : c.within));
      }
      case 'did': return didMatch(ctx.did || new Set(), c.deck, c.act);
      default: return false;
    }
  }

  // every control id a condition (or lesson) reads, so a snapshot only asks for what it needs
  function collectControlIds(node, out) {
    out = out || new Set();
    if (!node) return out;
    if (Array.isArray(node)) { node.forEach(n => collectControlIds(n, out)); return out; }
    if (typeof node !== 'object') return out;
    if ((node.type === 'ctl' || node.type === 'moved') && node.id) out.add(node.id);
    ['all', 'any'].forEach(k => collectControlIds(node[k], out));
    collectControlIds(node.not, out);
    collectControlIds(node.done, out);
    collectControlIds(node.steps, out);
    return out;
  }

  // snapshot from the desk: decks = window.djDecks() rows, getCtl = id -> value (may throw for an unknown control)
  function buildSnapshot(decks, ids, getCtl) {
    const snap = { decks: {}, ctl: {} };
    (decks || []).forEach(d => { snap.decks[d.id] = { file: d.file || null, playing: !!d.playing, time: d.time || 0, bpm: d.bpm || 0, visible: d.visible !== false }; });
    ids.forEach(id => {
      try { let v = getCtl(id); if (typeof v === 'boolean') v = v ? 1 : 0; if (typeof v === 'number' && isFinite(v)) snap.ctl[id] = v; } catch (e) { /* control not registered yet */ }
    });
    return snap;
  }

  // "deck.a.loop.toggle" -> "a:loop.toggle"; anything else (mixer.*) keeps no deck
  function didKeyFromControl(id) {
    const m = /^deck\.([a-d])\.(.+)$/.exec(id || '');
    return m ? m[1] + ':' + m[2] : null;
  }

  // ---- a running lesson ----
  function createSession(lesson, opts) {
    opts = opts || {};
    const steps = lesson.steps;
    let index = 0, finished = false, start = null, did = new Set();
    const completed = [];
    const onChange = opts.onChange || (() => {});

    function begin(snap) { start = snap || null; did = new Set(); }
    function recordDid(key) { if (key && !finished) did.add(key); }

    // returns true when this call moved the lesson forward
    function tick(snap) {
      if (finished) return false;
      if (!start) begin(snap);
      if (evalCond(steps[index].done, { snap, start, did })) {
        completed[index] = true;
        if (index === steps.length - 1) { finished = true; onChange(); return true; }
        index++; begin(snap); onChange();
        return true;
      }
      return false;
    }
    function skip(snap) {
      if (finished) return;
      if (index === steps.length - 1) { finished = true; } else { index++; begin(snap); }
      onChange();
    }
    function back(snap) {
      if (finished) { finished = false; } else if (index > 0) { index--; }
      completed[index] = false;
      begin(snap); onChange();
    }
    function restart(snap) { index = 0; finished = false; completed.length = 0; begin(snap); onChange(); }

    return {
      tick, skip, back, restart, recordDid,
      get step() { return finished ? null : steps[index]; },
      get index() { return index; },
      get total() { return steps.length; },
      get finished() { return finished; },
      get lesson() { return lesson; },
      isDone: i => !!completed[i],
    };
  }

  // ---- progress (which lessons were finished) ----
  const PROGRESS_KEY = 'djTutorProgress', LEVEL_KEY = 'djTutorLevel', SIDE_KEY = 'djTutorSide';
  function loadProgress(storage) {
    try { return JSON.parse(storage.getItem(PROGRESS_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveProgress(storage, p) { try { storage.setItem(PROGRESS_KEY, JSON.stringify(p)); } catch (e) { /* storage full or blocked */ } }
  function nextLesson(lessons, level, progress) {
    return lessons.find(l => l.level === level && !progress[l.id]) || null;
  }

  const core = { evalCond, didMatch, collectControlIds, buildSnapshot, didKeyFromControl, createSession, loadProgress, saveProgress, nextLesson, PROGRESS_KEY, LEVEL_KEY, DECK_IDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  if (typeof window === 'undefined') return;
  global.DJTutorCore = core;

  // ---- the panel ----
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function store() {
    try { const t = '__t'; localStorage.setItem(t, '1'); localStorage.removeItem(t); return localStorage; } catch (e) {
      const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } };
    }
  }

  function mount(root) {
    const T = global.TutorLessons;
    if (!T || root.querySelector('.tutor-fab')) return;
    const storage = store();
    const levels = T.LEVELS;
    let level = storage.getItem(LEVEL_KEY);
    if (levels.indexOf(level) < 0) level = levels[0];
    let progress = loadProgress(storage);
    let session = null, timer = null, highlighted = null, ids = [];

    const fab = el('button', 'ghost tutor-fab', 'Learn');
    fab.type = 'button'; fab.title = 'DJ tutor: guided lessons'; fab.setAttribute('aria-expanded', 'false');
    const panel = el('div', 'tutor-panel'); panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'DJ tutor');
    root.appendChild(fab); root.appendChild(panel);

    function ctlGet(id) { return global.DJControls ? global.DJControls.get(id) : undefined; }
    function snapshot() { return buildSnapshot(typeof global.djDecks === 'function' ? global.djDecks() : [], ids, ctlGet); }

    function clearHighlight() { if (highlighted) { highlighted.classList.remove('tutor-hl'); highlighted = null; } }
    function highlight(step) {
      clearHighlight();
      if (!step || !step.target) return;
      let node = null;
      try { node = root.querySelector(step.target); } catch (e) { /* bad selector in a lesson */ }
      if (node) { node.classList.add('tutor-hl'); highlighted = node; }
    }

    function stop() { if (timer) { clearInterval(timer); timer = null; } clearHighlight(); session = null; }
    function close() { panel.hidden = true; fab.setAttribute('aria-expanded', 'false'); stop(); }
    function open() { panel.hidden = false; fab.setAttribute('aria-expanded', 'true'); renderList(); }
    fab.addEventListener('click', () => (panel.hidden ? open() : close()));
    // for other parts of the page (the dashboard's side menu): same panel, same progress, same desk
    global.DJTutor = { open: () => { if (panel.hidden) open(); }, close, toggle: () => (panel.hidden ? open() : close()), isOpen: () => !panel.hidden };
    document.dispatchEvent(new CustomEvent('djtutor:ready'));

    // the panel can sit on either side, so it does not cover the deck you are being asked to use
    let side = storage.getItem(SIDE_KEY) === 'right' ? 'right' : 'left';
    function applySide() { panel.classList.toggle('tutor-right', side === 'right'); }
    applySide();

    function header(title) {
      const h = el('div', 'tutor-head');
      h.appendChild(el('strong', 'tutor-title', title));
      const mv = el('button', 'ghost tutor-x tutor-move', '⇄'); mv.type = 'button'; mv.title = 'Move the tutor to the other side'; mv.setAttribute('aria-label', 'Move the tutor to the other side');
      mv.addEventListener('click', () => { side = side === 'left' ? 'right' : 'left'; try { storage.setItem(SIDE_KEY, side); } catch (e) {} applySide(); });
      h.appendChild(mv);
      const x = el('button', 'ghost tutor-x', '×'); x.type = 'button'; x.title = 'Close the tutor'; x.setAttribute('aria-label', 'Close the tutor');
      x.addEventListener('click', close); h.appendChild(x);
      return h;
    }

    function renderList() {
      stop();
      panel.textContent = '';
      panel.appendChild(header('DJ tutor'));
      const lv = el('label', 'tutor-level', 'Level ');
      const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Lesson level');
      levels.forEach(l => { const o = document.createElement('option'); o.value = l; o.textContent = l[0].toUpperCase() + l.slice(1); if (l === level) o.selected = true; sel.appendChild(o); });
      sel.addEventListener('change', () => { level = sel.value; try { storage.setItem(LEVEL_KEY, level); } catch (e) {} renderList(); });
      lv.appendChild(sel); panel.appendChild(lv);
      const list = el('div', 'tutor-list');
      const mine = T.lessons.filter(l => l.level === level), next = nextLesson(T.lessons, level, progress);
      mine.forEach(l => {
        const b = el('button', 'tutor-lesson' + (progress[l.id] ? ' done' : '') + (next && next.id === l.id ? ' next' : ''));
        b.type = 'button';
        b.appendChild(el('span', 'tutor-check', progress[l.id] ? '✓' : ''));
        const t = el('span', 'tutor-lesson-text');
        t.appendChild(el('span', 'tutor-lesson-title', l.title));
        t.appendChild(el('span', 'tutor-lesson-sub', l.summary + ' · ' + l.steps.length + ' steps'));
        b.appendChild(t);
        b.addEventListener('click', () => startLesson(l));
        list.appendChild(b);
      });
      panel.appendChild(list);
      const foot = el('div', 'tutor-foot');
      const done = mine.filter(l => progress[l.id]).length;
      foot.appendChild(el('span', 'tutor-count', done + ' of ' + mine.length + ' done'));
      if (done) { const r = el('button', 'ghost', 'Reset'); r.type = 'button'; r.title = 'Forget which lessons you finished'; r.addEventListener('click', () => { progress = {}; saveProgress(storage, progress); renderList(); }); foot.appendChild(r); }
      panel.appendChild(foot);
    }

    function startLesson(lesson) {
      stop();
      ids = Array.from(collectControlIds(lesson));
      session = createSession(lesson, { onChange: renderStep });
      session.tick(snapshot());   // takes the starting snapshot; may complete a step that is already true
      renderStep();
      timer = setInterval(() => { if (session) session.tick(snapshot()); }, 250);
    }

    function renderStep() {
      if (!session) return;
      panel.textContent = '';
      const lesson = session.lesson;
      panel.appendChild(header(lesson.title));
      if (session.finished) {
        progress[lesson.id] = true; saveProgress(storage, progress);
        clearHighlight();
        if (timer) { clearInterval(timer); timer = null; }
        const done = el('div', 'tutor-done');
        done.appendChild(el('div', 'tutor-done-mark', '✓'));
        done.appendChild(el('p', null, 'Lesson complete: ' + lesson.title + '.'));
        panel.appendChild(done);
        const row = el('div', 'tutor-actions');
        const next = nextLesson(T.lessons, level, progress);
        if (next) { const n = el('button', null, 'Next: ' + next.title); n.type = 'button'; n.addEventListener('click', () => startLesson(next)); row.appendChild(n); }
        const again = el('button', 'ghost', 'Repeat'); again.type = 'button'; again.addEventListener('click', () => startLesson(lesson)); row.appendChild(again);
        const all = el('button', 'ghost', 'All lessons'); all.type = 'button'; all.addEventListener('click', renderList); row.appendChild(all);
        panel.appendChild(row);
        return;
      }
      const step = session.step;
      const dots = el('div', 'tutor-dots'); dots.setAttribute('aria-label', 'Step ' + (session.index + 1) + ' of ' + session.total);
      for (let i = 0; i < session.total; i++) dots.appendChild(el('span', 'tutor-dot' + (session.isDone(i) ? ' done' : '') + (i === session.index ? ' now' : '')));
      panel.appendChild(dots);
      panel.appendChild(el('div', 'tutor-step-title', (session.index + 1) + '. ' + step.title));
      panel.appendChild(el('p', 'tutor-text', step.text));
      if (step.hint) panel.appendChild(el('p', 'tutor-hint', step.hint));
      const row = el('div', 'tutor-actions');
      const back = el('button', 'ghost', 'Back'); back.type = 'button'; back.disabled = session.index === 0; back.addEventListener('click', () => session.back(snapshot())); row.appendChild(back);
      if (step.manual || !step.done) { const nx = el('button', null, 'Next'); nx.type = 'button'; nx.title = 'Move on when you have tried this'; nx.addEventListener('click', () => session.skip(snapshot())); row.appendChild(nx); }
      const skip = el('button', 'ghost', 'Skip'); skip.type = 'button'; skip.title = 'Move on without doing this step'; skip.addEventListener('click', () => session.skip(snapshot())); row.appendChild(skip);
      const list = el('button', 'ghost', 'All lessons'); list.type = 'button'; list.addEventListener('click', renderList); row.appendChild(list);
      panel.appendChild(row);
      highlight(step);
    }

    // clicks on deck buttons and pads, and control changes (MIDI, keyboard, Leap), count as "did"
    function noteClick(e) {
      if (!session) return;
      const t = e.target && e.target.closest ? e.target.closest('[data-act], .pad, [data-stem]') : null;
      const deckEl = t && t.closest('[data-deck-id]');
      if (!t || !deckEl) return;
      session.recordDid(deckEl.dataset.deckId + ':' + (t.classList.contains('pad') ? 'pad' : t.dataset.stem ? 'stem.' + t.dataset.stem : t.dataset.act));
    }
    root.addEventListener('pointerdown', noteClick, true);
    root.addEventListener('click', noteClick, true);
    if (global.DJControls && global.DJControls.on) {
      global.DJControls.on('change', id => { if (session) session.recordDid(didKeyFromControl(id)); });
    }
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) close(); });
  }

  document.addEventListener('djdesk:ready', e => mount(e.detail.root));
})(typeof window !== 'undefined' ? window : globalThis);
