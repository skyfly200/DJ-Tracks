/* DJ tutor, stage 1: guided lessons that watch the desk and move on as each step is done.

   The tutor only READS. It never presses a control, moves a fader, loads a track or touches the audio graph.
   It polls a snapshot of the desk (buildState), checks each step's `done` condition against it, and advances.

   Layers
     evalCondition / expandPath   pure: a lesson step's condition against a state snapshot
     buildState                   pure: turns djDecks() + DJControls.get() (+ a few DOM reads) into the snapshot
     createTutor                  pure: lesson runner (start, tick, skip, back, progress). No DOM, no timers.
     mountTutor                   browser only: the overlay panel, the highlight ring and the poll loop

   Lessons are data (tutor_lessons.json), so lessons can be added without code. A step looks like
     { "id": "play", "title": "...", "text": "...", "hint": "...", "target": ".deck-a [data-act=play]",
       "done": <condition>, "hold": 1500 }
   A step with no `done` is manual: the learner presses Next.

   Conditions
     { "path": "decks.a.playing" }                         true when the value is truthy
     { "path": "decks.b.vol", "op": "<", "value": -20 }
     { "path": "decks.*.playing" }                          `*` matches any child: true if any of them passes
     { "all": [c, c] }  { "any": [c, c] }  { "not": c }
   Ops: truthy (default), falsy, ==, !=, >, >=, <, <=, between [lo, hi], within value +- tol,
        changed (differs from the value when the step began, by more than tol), rose / fell (by at least value
        since the step began). A missing or null value never passes a numeric op.
   `hold` is how many milliseconds the condition must stay true, so a step is not passed by a fleeting value. */
(function (global) {
  'use strict';

  const DECK_IDS = ['a', 'b', 'c', 'd'];
  const STORAGE_KEY = 'djTutorProgress';
  const isNum = v => typeof v === 'number' && isFinite(v);

  // ---------- conditions ----------

  // Expand a dotted path with `*` wildcards into the concrete paths that exist in `obj`.
  function expandPath(obj, path) {
    const parts = String(path).split('.');
    let out = [[]];
    for (const part of parts) {
      const next = [];
      for (const p of out) {
        const node = getAt(obj, p);
        if (part === '*') {
          if (node && typeof node === 'object') Object.keys(node).forEach(k => next.push(p.concat(k)));
        } else next.push(p.concat(part));
      }
      out = next;
    }
    return out;
  }
  function getAt(obj, parts) {
    let v = obj;
    for (const k of parts) {
      if (v === null || v === undefined || typeof v !== 'object') return undefined;
      v = v[k];
    }
    return v;
  }

  const OPS = ['truthy', 'falsy', '==', '!=', '>', '>=', '<', '<=', 'between', 'within', 'changed', 'rose', 'fell'];

  function compare(cond, v, base) {
    const op = cond.op || 'truthy', t = cond.value;
    switch (op) {
      case 'truthy': return !!v;
      case 'falsy': return v === null || v === undefined || !v;
      case '==': return v === t;
      case '!=': return v !== t;
      case '>': return isNum(v) && v > t;
      case '>=': return isNum(v) && v >= t;
      case '<': return isNum(v) && v < t;
      case '<=': return isNum(v) && v <= t;
      case 'between': return isNum(v) && Array.isArray(t) && v >= t[0] && v <= t[1];
      case 'within': return isNum(v) && Math.abs(v - t) <= (cond.tol || 0);
      case 'changed':
        if (isNum(v) && isNum(base)) return Math.abs(v - base) > (cond.tol || 0.001);
        return v !== base;
      case 'rose': return isNum(v) && isNum(base) && v - base >= t;
      case 'fell': return isNum(v) && isNum(base) && base - v >= t;
      default: return false;
    }
  }

  function evalCondition(cond, state, base) {
    if (!cond || typeof cond !== 'object') return false;
    if (cond.all) return cond.all.every(c => evalCondition(c, state, base));
    if (cond.any) return cond.any.some(c => evalCondition(c, state, base));
    if (cond.not) return !evalCondition(cond.not, state, base);
    if (!cond.path) return false;
    const paths = expandPath(state, cond.path);
    return paths.some(p => compare(cond, getAt(state, p), base ? getAt(base, p) : undefined));
  }

  // every {path} used by a condition tree (for validating lesson files)
  function conditionPaths(cond, out) {
    out = out || [];
    if (!cond || typeof cond !== 'object') return out;
    (cond.all || cond.any || []).forEach(c => conditionPaths(c, out));
    if (cond.not) conditionPaths(cond.not, out);
    if (cond.path) out.push(cond);
    return out;
  }

  // ---------- state snapshot (read only) ----------

  /* src.decks()    what window.djDecks() returns
     src.get(id)    DJControls.get: reads one control value (throws for an unknown id)
     src.extra(id)  optional: { loopOn, cues } for a deck, read from the page
     Nothing else is called, so the tutor cannot change the desk. */
  function buildState(src) {
    const safe = (id, fallback) => { try { const v = src.get(id); return v === undefined ? fallback : v; } catch (e) { return fallback; } };
    const list = (src.decks && src.decks()) || [];
    const decks = {};
    DECK_IDS.forEach(id => {
      const d = list.find(x => x.id === id) || {};
      const P = 'deck.' + id + '.';
      const extra = (src.extra && src.extra(id)) || {};
      decks[id] = {
        visible: !!d.visible, loaded: !!d.file, file: d.file || null,
        playing: !!d.playing, time: d.time || 0, duration: d.duration || 0,
        bpm: isNum(d.bpm) && d.bpm > 0 ? d.bpm : null, master: !!d.master,
        pfl: !!safe(P + 'pfl', false), autoSync: !!safe(P + 'autoSync', false), keylock: !!safe(P + 'keylock', false),
        tempo: safe(P + 'tempo', 0), vol: safe(P + 'vol', 0), filter: safe(P + 'filter', 0), fx: safe(P + 'fx.amount', 0),
        eq: { high: safe(P + 'eq.high', 0), mid: safe(P + 'eq.mid', 0), low: safe(P + 'eq.low', 0) },
        kill: { high: !!safe(P + 'eq.high.kill', false), mid: !!safe(P + 'eq.mid.kill', false), low: !!safe(P + 'eq.low.kill', false) },
        loopOn: !!extra.loopOn, cues: extra.cues || 0,
      };
    });
    const a = decks.a, b = decks.b;
    return {
      decks,
      mixer: { crossfader: safe('mixer.crossfader', 0.5), master: safe('mixer.master', 0), monitor: safe('mixer.monitor', 0.7), cueMix: safe('mixer.cueMix', 0) },
      derived: {
        bpmDiff: a.bpm && b.bpm ? Math.abs(a.bpm - b.bpm) : null,
        bothPlaying: a.playing && b.playing,
        playingCount: DECK_IDS.filter(id => decks[id].playing).length,
      },
    };
  }

  // ---------- lesson runner ----------

  function checkLessons(lessons) {
    const problems = [], ids = new Set();
    if (!Array.isArray(lessons) || !lessons.length) return ['no lessons'];
    lessons.forEach((l, i) => {
      const at = 'lesson ' + (l && l.id || i);
      if (!l || !l.id) problems.push(at + ': missing id');
      else if (ids.has(l.id)) problems.push(at + ': duplicate id');
      else ids.add(l.id);
      if (!l || !l.title) problems.push(at + ': missing title');
      if (!l || !Array.isArray(l.steps) || !l.steps.length) { problems.push(at + ': no steps'); return; }
      const stepIds = new Set();
      l.steps.forEach((s, j) => {
        const sat = at + ' step ' + (s && s.id || j);
        if (!s || !s.id) problems.push(sat + ': missing id');
        else if (stepIds.has(s.id)) problems.push(sat + ': duplicate id');
        else stepIds.add(s.id);
        if (!s || !s.title || !s.text) problems.push(sat + ': needs title and text');
        if (s && s.done) conditionPaths(s.done).forEach(c => {
          if (c.op && OPS.indexOf(c.op) < 0) problems.push(sat + ': unknown op ' + c.op);
        });
      });
    });
    return problems;
  }

  function createTutor(opts) {
    opts = opts || {};
    const lessons = opts.lessons || [];
    const getState = opts.getState;
    const now = opts.now || (() => Date.now());
    const storage = opts.storage !== undefined ? opts.storage : (typeof localStorage !== 'undefined' ? localStorage : null);
    const listeners = [];
    let completed = {};
    let cur = null;   // { lesson, index, base, since, finished, done: [bool per step] }

    try { if (storage) completed = JSON.parse(storage.getItem(STORAGE_KEY) || '{}') || {}; } catch (e) { completed = {}; }

    function emit(type) { listeners.slice().forEach(fn => { try { fn(type, status()); } catch (e) { console.error(e); } }); }
    function on(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }
    function persist() { try { if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(completed)); } catch (e) {} }

    function list() {
      return lessons.map(l => ({ id: l.id, title: l.title, summary: l.summary || '', steps: l.steps.length, completed: !!completed[l.id] }));
    }
    function begin(i) { cur.index = i; cur.base = getState(); cur.since = null; }

    function start(id) {
      const lesson = lessons.find(l => l.id === id);
      if (!lesson) return false;
      cur = { lesson, index: 0, base: null, since: null, finished: false, done: lesson.steps.map(() => false) };
      begin(0);
      emit('start');
      return true;
    }
    function stop() { if (!cur) return; cur = null; emit('stop'); }

    function advance() {
      cur.done[cur.index] = true;
      cur.since = null;
      if (cur.index + 1 >= cur.lesson.steps.length) {
        cur.finished = true;
        completed[cur.lesson.id] = now();
        persist();
        emit('complete');
      } else { begin(cur.index + 1); emit('step'); }
    }

    // call this on a timer; it moves on at most one step per call
    function tick() {
      if (!cur || cur.finished) return;
      const step = cur.lesson.steps[cur.index];
      if (!step.done) return;   // manual step
      const state = getState();
      if (evalCondition(step.done, state, cur.base)) {
        if (!step.hold) { advance(); return; }
        if (cur.since === null) cur.since = now();
        if (now() - cur.since >= step.hold) advance();
      } else cur.since = null;
    }
    function next() { if (cur && !cur.finished) advance(); }   // Next on a manual step, or Skip
    function back() {
      if (!cur || cur.index === 0) return;
      cur.finished = false;
      cur.done[cur.index - 1] = false;
      begin(cur.index - 1);
      emit('step');
    }
    function restart() { if (cur) start(cur.lesson.id); }
    function resetProgress() { completed = {}; persist(); emit('progress'); }

    function status() {
      if (!cur) return { active: false, lessons: list() };
      const step = cur.lesson.steps[cur.index];
      return {
        active: true, finished: cur.finished,
        lesson: { id: cur.lesson.id, title: cur.lesson.title },
        index: cur.index, total: cur.lesson.steps.length,
        step: cur.finished ? null : { id: step.id, title: step.title, text: step.text, hint: step.hint || '', target: step.target || '', manual: !step.done },
        done: cur.done.slice(),
        steps: cur.lesson.steps.map((s, i) => ({ id: s.id, title: s.title, done: cur.done[i] })),
        holding: cur.since !== null,
      };
    }

    return { list, start, stop, tick, next, back, restart, resetProgress, status, on };
  }

  // ---------- browser: overlay ----------

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function mountTutor(root, lessons) {
    if (!root || root.querySelector('.tutor-fab')) return null;
    const C = global.DJControls;
    const decksFn = () => (typeof global.djDecks === 'function' ? global.djDecks() : []);
    const extra = id => {
      const deck = root.querySelector('.deck-' + id);
      if (!deck) return {};
      const loopBtn = deck.querySelector('[data-f=loopBtn]');
      return { loopOn: !!(loopBtn && loopBtn.classList.contains('on')), cues: deck.querySelectorAll('.pad.set').length };
    };
    const getState = () => buildState({ decks: decksFn, get: id => C.get(id), extra });
    const tutor = createTutor({ lessons, getState });

    const fab = document.createElement('button');
    fab.type = 'button'; fab.className = 'ghost tutor-fab'; fab.textContent = 'Tutor';
    fab.title = 'Guided lessons that watch the desk and tick off each step';
    const panel = document.createElement('aside');
    panel.className = 'tutor-panel'; panel.hidden = true;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'DJ tutor');
    const ring = document.createElement('div');
    ring.className = 'tutor-ring'; ring.hidden = true;
    root.append(fab, panel, ring);

    let targetSel = '';
    function render() {
      const s = tutor.status();
      if (!s.active) {
        const rows = s.lessons.map(l =>
          `<button type="button" class="tutor-lesson" data-lesson="${esc(l.id)}"><span class="tutor-check${l.completed ? ' on' : ''}" aria-hidden="true"></span>` +
          `<span><b>${esc(l.title)}</b><small>${esc(l.summary)} · ${l.steps} steps</small></span></button>`).join('');
        panel.innerHTML = `<header title="Drag to move"><b>DJ tutor</b><button type="button" class="tutor-x" data-t="hide" aria-label="Close the tutor">×</button></header>` +
          `<p class="tutor-intro">Pick a lesson. The tutor watches the desk and ticks each step off as you do it. It never touches the controls for you.</p>` +
          `<div class="tutor-list">${rows}</div><footer><button type="button" data-t="reset">Reset progress</button></footer>`;
        targetSel = '';
      } else {
        const steps = s.steps.map((st, i) =>
          `<li class="${st.done ? 'done' : i === s.index ? 'now' : ''}"><span class="tutor-check${st.done ? ' on' : ''}" aria-hidden="true"></span>${esc(st.title)}</li>`).join('');
        const pct = Math.round(100 * s.done.filter(Boolean).length / s.total);
        let body;
        if (s.finished) body = `<div class="tutor-cur"><b>Lesson complete</b><p>Nice work. Pick another lesson, or run this one again.</p></div>`;
        else body = `<div class="tutor-cur" aria-live="polite"><b>${esc(s.step.title)}</b><p>${esc(s.step.text)}</p>` +
          (s.step.hint ? `<p class="tutor-hint">${esc(s.step.hint)}</p>` : '') +
          (s.holding ? `<p class="tutor-hold">Hold it there…</p>` : '') + `</div>`;
        panel.innerHTML = `<header title="Drag to move"><b>${esc(s.lesson.title)}</b><button type="button" class="tutor-x" data-t="hide" aria-label="Hide the tutor">×</button></header>` +
          `<div class="tutor-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>` +
          body + `<ol class="tutor-steps">${steps}</ol>` +
          `<footer><button type="button" data-t="back"${s.index === 0 ? ' disabled' : ''}>Back</button>` +
          (s.finished ? `<button type="button" data-t="restart">Again</button>` : `<button type="button" data-t="next">${s.step.manual ? 'Next' : 'Skip step'}</button>`) +
          `<button type="button" data-t="quit">All lessons</button></footer>`;
        targetSel = s.finished ? '' : s.step.target;
      }
      placeRing();
    }

    function placeRing() {
      let el = null;
      if (targetSel && !panel.hidden) { try { el = root.querySelector(targetSel); } catch (e) { el = null; } }
      const r = el && el.getBoundingClientRect();
      if (!r || (!r.width && !r.height) || r.bottom < 0 || r.top > innerHeight) { ring.hidden = true; return; }
      ring.hidden = false;
      Object.assign(ring.style, { left: r.left - 4 + 'px', top: r.top - 4 + 'px', width: r.width + 8 + 'px', height: r.height + 8 + 'px' });
    }

    panel.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.lesson) tutor.start(b.dataset.lesson);
      else if (b.dataset.t === 'hide') { panel.hidden = true; placeRing(); }
      else if (b.dataset.t === 'next') tutor.next();
      else if (b.dataset.t === 'back') tutor.back();
      else if (b.dataset.t === 'restart') tutor.restart();
      else if (b.dataset.t === 'quit') tutor.stop();
      else if (b.dataset.t === 'reset') tutor.resetProgress();
    });
    // the desk fills the window, so the panel can be dragged off whatever it is covering
    let drag = null;
    panel.addEventListener('pointerdown', e => {
      const h = e.target.closest('header');
      if (!h || e.target.closest('button')) return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId };
      h.setPointerCapture(e.pointerId);
    });
    panel.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const x = Math.max(0, Math.min(innerWidth - 80, e.clientX - drag.dx)), y = Math.max(0, Math.min(innerHeight - 40, e.clientY - drag.dy));
      Object.assign(panel.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
      placeRing();
    });
    const endDrag = () => { drag = null; };
    panel.addEventListener('pointerup', endDrag); panel.addEventListener('pointercancel', endDrag);
    fab.addEventListener('click', () => { panel.hidden = !panel.hidden; if (!panel.hidden) render(); else placeRing(); });
    tutor.on(render);
    render();
    setInterval(() => { tutor.tick(); placeRing(); }, 250);
    return tutor;
  }

  function boot() {
    const start = root => {
      if (!root || !global.DJControls) return;
      fetch('tutor_lessons.json', { cache: 'no-store' })
        .then(r => r.json())
        .then(data => {
          const problems = checkLessons(data.lessons);
          if (problems.length) { console.warn('tutor lessons:', problems); return; }
          global.djTutor = mountTutor(root, data.lessons);
        })
        .catch(e => console.warn('DJ tutor lessons not loaded', e));
    };
    document.addEventListener('djdesk:ready', e => start(e.detail && e.detail.root));
    const live = document.getElementById('djRoot');
    if (live && global.DJControls && global.DJControls.has('mixer.crossfader')) start(live);   // desk was ready before this script ran
  }

  const api = { evalCondition, expandPath, conditionPaths, buildState, createTutor, checkLessons, OPS, STORAGE_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') { global.DJTutor = api; boot(); }
})(typeof window !== 'undefined' ? window : globalThis);
