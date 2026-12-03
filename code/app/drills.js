/* Mixing drills for the DJ Desk: short, scored practice exercises for core skills.

   Like the tutor, the drills only READ. They never press a control, move a fader, load a track or touch the audio graph.
   A drill reads a snapshot of the desk (buildDrillState), scores what the learner does, and shows the score when it ends.
   Scores are 0-100 and kept in this browser only (localStorage, key djDrillBest). Nothing is sent anywhere.

   Layers
     scoreBand, gradeFor         pure: map an error to a 0-1 credit, and a score to a label
     buildDrillState             pure: turns window.djDrillState() (or djDecks()) + DJControls.get into the snapshot
     DRILLS                      pure: the drill definitions. Each create() returns a runner with feed(state, tMs)
     createDrillSession          pure: runs one drill at a time, keeps best scores. No DOM, no timers.
     mountDrills                 browser only: the Drills button, the panel and the poll loop

   The drills do not depend on the tutor. A tutor of any shape can offer them: window.DJDrills.open('tempo') opens the
   panel on a drill, and DJDrills.list() names them.

   Snapshot (all a drill ever sees)
     { decks: { a: { loaded, playing, time, bpm, trackBpm, rate, beats, master, cuePt, cues, loop:{on,inT,outT} }, ... },
       crossfader: 0..1 }
   bpm is the played BPM (track BPM x tempo), trackBpm the BPM in track time. beats is the track's beat grid in seconds;
   beat 0 is taken as the first downbeat, as in beat_match.js. */
(function (global) {
  'use strict';

  const DECK_IDS = ['a', 'b', 'c', 'd'];
  const BEST_KEY = 'djDrillBest';
  const isNum = v => typeof v === 'number' && isFinite(v);
  const BM = typeof require === 'function' && typeof module !== 'undefined' ? require('./beat_match.js') : global.BeatMatch;

  // ---------- scoring ----------

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // 1 up to `perfect`, 0 from `zero` on, a straight line between
  function scoreBand(err, perfect, zero) {
    if (!isNum(err)) return 0;
    const e = Math.abs(err);
    if (e <= perfect) return 1;
    if (e >= zero) return 0;
    return 1 - (e - perfect) / (zero - perfect);
  }
  const toScore = credit => Math.round(100 * clamp(credit, 0, 1));
  function gradeFor(score) {
    if (score >= 90) return 'Locked in';
    if (score >= 75) return 'Solid';
    if (score >= 50) return 'Getting there';
    return 'Keep practising';
  }
  const signMs = ms => (ms >= 0 ? '+' : '-') + Math.abs(Math.round(ms)) + ' ms';

  // ---------- state snapshot (read only) ----------

  /* src.rows()  window.djDrillState() (richer) or window.djDecks()
     src.get(id) DJControls.get: one control value (may throw for an unknown id) */
  function buildDrillState(src) {
    const safe = (id, fb) => { try { const v = src.get(id); return v === undefined ? fb : v; } catch (e) { return fb; } };
    const rows = (src.rows && src.rows()) || [];
    const decks = {};
    DECK_IDS.forEach(id => {
      const d = rows.find(x => x.id === id) || {};
      const loop = d.loop || {};
      decks[id] = {
        visible: !!d.visible, loaded: !!d.file, playing: !!d.playing, time: d.time || 0,
        bpm: isNum(d.bpm) && d.bpm > 0 ? d.bpm : null,
        trackBpm: isNum(d.trackBpm) && d.trackBpm > 0 ? d.trackBpm : null,
        rate: isNum(d.rate) && d.rate > 0 ? d.rate : 1,
        beats: Array.isArray(d.beats) && d.beats.length > 1 ? d.beats : null,
        master: !!d.master, cuePt: d.cuePt || 0, cues: d.cues || {},
        loop: { on: !!loop.on, inT: isNum(loop.inT) ? loop.inT : null, outT: isNum(loop.outT) ? loop.outT : null },
      };
    });
    return { decks, crossfader: safe('mixer.crossfader', 0.5) };
  }

  // ---------- helpers ----------

  const usable = d => d && d.visible !== false && d.loaded;
  // the two playing decks a tempo drill compares: the master (else the first) and the next one
  function playingPair(state, need) {
    const ids = DECK_IDS.filter(id => { const d = state.decks[id]; return usable(d) && d.playing && need(d); });
    if (ids.length < 2) return null;
    const ref = ids.find(id => state.decks[id].master) || ids[0];
    return { ref, deck: ids.find(id => id !== ref) };
  }
  const playedBpm = d => d.bpm || (d.trackBpm ? d.trackBpm * d.rate : null);
  const spbMs = d => d.trackBpm ? 60000 / d.trackBpm : null;   // one beat in track time, ms
  const beatInBar = pos => ((Math.round(pos) % 4) + 4) % 4 + 1;

  // ---------- drills: matching over a window (tempo, beat alignment) ----------

  /* Both decks must be playing. The learner has `duration` ms; the score is the average credit over the last
     `scored` ms, so there is time to bring the tempo in first. measure(ref, deck) returns { err, credit } or null. */
  function windowRunner(cfg) {
    let t0 = null, last = null, pair = null, sumDt = 0, sumCredit = 0, tolDt = 0, errNow = null, lockedAt = null, lockSince = null, finalErrs = [];
    return {
      feed(state, t) {
        if (t0 === null) {
          pair = playingPair(state, cfg.need);
          if (!pair) return { phase: 'blocked', message: cfg.blocked };
          t0 = t; last = t;
        }
        const elapsed = t - t0, dt = Math.min(Math.max(t - last, 0), 500);
        last = t;
        const a = state.decks[pair.ref], b = state.decks[pair.deck];
        const m = usable(a) && usable(b) && a.playing && b.playing ? cfg.measure(a, b) : null;
        errNow = m ? m.err : null;
        const credit = m ? m.credit : 0, inTol = m ? Math.abs(m.err) <= cfg.tol : false;
        if (inTol) { if (lockSince === null) lockSince = t; if (lockedAt === null && t - lockSince >= 1000) lockedAt = (lockSince - t0) / 1000; } else lockSince = null;
        const scoring = elapsed >= cfg.duration - cfg.scored;
        if (scoring && dt) { sumDt += dt; sumCredit += credit * dt; if (inTol) tolDt += dt; if (m) finalErrs.push(Math.abs(m.err)); }
        if (elapsed >= cfg.duration) {
          const score = sumDt ? toScore(sumCredit / sumDt) : 0;
          const avg = finalErrs.length ? finalErrs.reduce((x, y) => x + y, 0) / finalErrs.length : null;
          return { phase: 'done', result: { score, grade: gradeFor(score), details: [
            { label: cfg.errLabel, value: avg == null ? 'n/a' : cfg.fmt(avg) + ' on average' },
            { label: 'In tolerance (' + cfg.fmt(cfg.tol) + ')', value: Math.round(100 * (sumDt ? tolDt / sumDt : 0)) + '% of the scored window' },
            { label: 'First locked', value: lockedAt == null ? 'never held for 1 s' : lockedAt.toFixed(1) + ' s in' },
          ] } };
        }
        return { phase: 'live', message: scoring ? cfg.live : 'Bring it in. Scoring starts in ' + Math.ceil((cfg.duration - cfg.scored - elapsed) / 1000) + ' s.',
          scoring, progress: elapsed / cfg.duration, readout: [{ label: cfg.errLabel, value: errNow == null ? 'n/a' : cfg.fmt(errNow) }] };
      },
    };
  }

  const tempoDrill = {
    id: 'tempo', title: 'Match the tempo',
    summary: 'Bring two playing decks to the same BPM and hold it',
    how: 'Play two decks with different BPMs. Use the tempo fader (not Sync or Auto) to bring them together. You have 20 s; the last 10 s are scored.',
    create: () => windowRunner({
      need: d => d.bpm, blocked: 'Load and play a track on two decks to begin.',
      duration: 20000, scored: 10000, tol: 0.3, errLabel: 'BPM difference', live: 'Hold it there.',
      fmt: v => v.toFixed(2) + ' BPM',
      measure: (a, b) => { const err = Math.abs(a.bpm - b.bpm); return { err, credit: scoreBand(err, 0.1, 1.5) }; },
    }),
  };

  const alignDrill = {
    id: 'align', title: 'Line up the beats',
    summary: 'With the tempos matched, nudge one deck until its kicks land on the other\'s',
    how: 'Play two decks at the same tempo. Nudge or jog one deck so its beat lands on the other. Turn Auto sync off. You have 25 s; the last 10 s are scored.',
    create: () => windowRunner({
      need: d => d.beats && d.bpm, blocked: 'Play two decks that have beat grids to begin.',
      duration: 25000, scored: 10000, tol: 25, errLabel: 'Beat offset', live: 'Keep the beats together.',
      fmt: v => Math.round(v) + ' ms',
      measure: (a, b) => {
        const e = BM ? BM.phaseError(a.beats, a.time, b.beats, b.time) : null;
        if (e == null) return null;
        const err = Math.abs(e) * 60000 / playedBpm(a);   // played time, so a deck that is sped up is not flattered
        return { err, credit: scoreBand(err, 15, 120) };
      },
    }),
  };

  // ---------- drills: one move (crossfader, loop, cue) ----------

  const crossfaderDrill = {
    id: 'crossfader', title: 'Crossfade on the beat',
    summary: 'Slide the crossfader across and land it on a beat, smoothly',
    how: 'Play a deck with a beat grid and park the crossfader fully to one side. Then slide it all the way to the other side so it arrives exactly on a beat, without wobbling.',
    create() {
      const END = 0.1, LEAVE = 0.12;
      let t0 = null, from = null, startT = null, back = 0, prev = null, ref = null;
      return {
        feed(state, t) {
          if (t0 === null) t0 = t;
          const xf = state.crossfader;
          if (!isNum(xf)) return { phase: 'blocked', message: 'The crossfader is not available.' };
          const id = DECK_IDS.find(i => state.decks[i].playing && state.decks[i].beats && state.decks[i].trackBpm && usable(state.decks[i]));
          if (!id) return { phase: 'blocked', message: 'Play a deck that has a beat grid to begin.' };
          if (from === null) {
            if (xf <= END) from = 0; else if (xf >= 1 - END) from = 1;
            else { t0 = t; return { phase: 'blocked', message: 'Park the crossfader fully to one side.' }; }
            t0 = t;
          }
          const dest = from === 0 ? 1 : 0, dir = dest - from, d = state.decks[id];
          if (startT === null) {
            if (Math.abs(xf - from) <= LEAVE) {
              if (t - t0 > 40000) return { phase: 'done', result: failed('No crossfade in 40 s.') };
              return { phase: 'live', message: 'Ready. Slide it across when you like.', progress: (t - t0) / 40000, readout: [] };
            }
            startT = t; prev = xf; back = 0; ref = id;
          }
          // wobble: how far the fader moved against its direction of travel
          const step = (xf - prev) * dir;
          if (step < 0) back += -step;
          prev = xf;
          const arrived = dest === 1 ? xf >= 1 - END : xf <= END;
          if (arrived) {
            const dk = state.decks[ref] && state.decks[ref].playing ? state.decks[ref] : d;
            const pos = BM.beatPos(dk.beats, dk.time), frac = pos - Math.round(pos);
            const errMs = frac * 60000 / (playedBpm(dk) || dk.trackBpm);
            const timing = scoreBand(errMs, 30, 0.5 * 60000 / (playedBpm(dk) || dk.trackBpm));
            const smooth = 1 - clamp(back / 0.25, 0, 1);
            const score = toScore(0.7 * timing + 0.3 * smooth);
            return { phase: 'done', result: { score, grade: gradeFor(score), details: [
              { label: 'Landed', value: signMs(errMs) + (errMs >= 0 ? ' after' : ' before') + ' the nearest beat (beat ' + beatInBar(pos) + ' of the bar)' },
              { label: 'Move length', value: ((t - startT) / 1000).toFixed(1) + ' s' },
              { label: 'Wobble', value: back < 0.02 ? 'none' : Math.round(back * 100) + '% of the fader travel backwards' },
            ] } };
          }
          if (Math.abs(xf - from) <= END && t - startT > 1500) { startT = null; t0 = t; return { phase: 'live', message: 'Back at the start. Try the move again.', readout: [] }; }
          return { phase: 'live', message: 'Land it on a beat.', readout: [{ label: 'Crossfader', value: Math.round(xf * 100) + '%' }] };
        },
      };
    },
  };

  const loopDrill = {
    id: 'loop', title: 'Loop in time',
    summary: 'Set a loop whose start and end sit on the beat grid',
    how: 'Play a deck and set a loop with Loop in and Loop out. Turn Quantize off for a real test. The loop should start and end on beats and be a whole number of beats long.',
    create() {
      const LENGTHS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
      let t0 = null, base = null;
      const sig = d => d.loop.on && d.loop.inT != null && d.loop.outT != null ? d.loop.inT + ':' + d.loop.outT : '';
      return {
        feed(state, t) {
          const ids = DECK_IDS.filter(i => usable(state.decks[i]) && state.decks[i].playing && state.decks[i].trackBpm);
          if (!ids.length) return { phase: 'blocked', message: 'Play a track to begin.' };
          if (t0 === null) { t0 = t; base = {}; DECK_IDS.forEach(i => { base[i] = sig(state.decks[i]); }); }
          for (const id of ids) {
            const d = state.decks[id], s = sig(d);
            if (!s || s === base[id]) continue;
            const spb = 60 / d.trackBpm, grid = d.beats;
            const len = grid ? BM.beatPos(grid, d.loop.outT) - BM.beatPos(grid, d.loop.inT) : (d.loop.outT - d.loop.inT) / spb;
            const nearest = LENGTHS.reduce((best, L) => Math.abs(L - len) < Math.abs(best - len) ? L : best, LENGTHS[0]);
            const lenMs = Math.abs(len - nearest) * spb * 1000;
            const startPos = grid ? BM.beatPos(grid, d.loop.inT) : null;
            const startMs = startPos == null ? null : Math.abs(startPos - Math.round(startPos)) * spb * 1000;
            const lenCredit = scoreBand(lenMs, 15, spb * 500), startCredit = startMs == null ? null : scoreBand(startMs, 15, spb * 500);
            const score = toScore(startCredit == null ? lenCredit : (lenCredit + startCredit) / 2);
            return { phase: 'done', result: { score, grade: gradeFor(score), details: [
              { label: 'Loop length', value: len.toFixed(2) + ' beats (nearest: ' + nearest + '), ' + Math.round(lenMs) + ' ms off' },
              { label: 'Loop start', value: startMs == null ? 'no beat grid to check it against' : Math.round(startMs) + ' ms from the nearest beat' },
            ] } };
          }
          if (t - t0 > 45000) return { phase: 'done', result: failed('No loop set in 45 s.') };
          return { phase: 'live', message: 'Set a loop: Loop in, then Loop out.', progress: (t - t0) / 45000, readout: [] };
        },
      };
    },
  };

  const cueDrill = {
    id: 'cue', title: 'Cue on the bar line',
    summary: 'Drop a cue exactly on the first beat of a bar',
    how: 'Set a hot cue pad (or the cue point) at the start of a bar. Turn Quantize off for a real test. The first beat of the grid counts as beat 1 of a bar.',
    create() {
      let t0 = null, base = null;
      const snap = d => ({ cuePt: d.cuePt, cues: Object.assign({}, d.cues) });
      return {
        feed(state, t) {
          const ids = DECK_IDS.filter(i => usable(state.decks[i]) && state.decks[i].beats && state.decks[i].trackBpm);
          if (!ids.length) return { phase: 'blocked', message: 'Load a track that has a beat grid to begin.' };
          if (t0 === null) { t0 = t; base = {}; DECK_IDS.forEach(i => { base[i] = snap(state.decks[i]); }); }
          for (const id of ids) {
            const d = state.decks[id], b = base[id];
            let at = null;
            Object.keys(d.cues).forEach(n => { if (b.cues[n] !== d.cues[n]) at = d.cues[n]; });
            if (at === null && d.cuePt !== b.cuePt && d.cuePt > 0) at = d.cuePt;
            if (at === null) continue;
            const pos = BM.beatPos(d.beats, at), offBeats = pos - Math.round(pos / 4) * 4, spb = 60000 / d.trackBpm;
            const ms = offBeats * spb, score = toScore(scoreBand(ms, 25, spb));
            return { phase: 'done', result: { score, grade: gradeFor(score), details: [
              { label: 'Cue position', value: signMs(ms) + (ms >= 0 ? ' after' : ' before') + ' the nearest bar line' },
              { label: 'Landed on', value: 'beat ' + beatInBar(pos) + ' of the bar' },
            ] } };
          }
          if (t - t0 > 45000) return { phase: 'done', result: failed('No cue set in 45 s.') };
          return { phase: 'live', message: 'Drop a cue on the first beat of a bar.', progress: (t - t0) / 45000, readout: [] };
        },
      };
    },
  };

  function failed(reason) { return { score: 0, grade: gradeFor(0), details: [{ label: 'Result', value: reason }] }; }

  const DRILLS = [tempoDrill, alignDrill, crossfaderDrill, loopDrill, cueDrill];

  // ---------- session ----------

  function createDrillSession(opts) {
    opts = opts || {};
    const drills = opts.drills || DRILLS;
    const getState = opts.getState;
    const now = opts.now || (() => Date.now());
    const storage = opts.storage !== undefined ? opts.storage : (typeof localStorage !== 'undefined' ? localStorage : null);
    const listeners = [];
    let best = {}, cur = null;   // cur: { drill, runner, view }
    try { if (storage) best = JSON.parse(storage.getItem(BEST_KEY) || '{}') || {}; } catch (e) { best = {}; }

    function emit(type) { listeners.slice().forEach(fn => { try { fn(type, status()); } catch (e) { console.error(e); } }); }
    function on(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }
    function persist() { try { if (storage) storage.setItem(BEST_KEY, JSON.stringify(best)); } catch (e) {} }
    function list() { return drills.map(d => ({ id: d.id, title: d.title, summary: d.summary, how: d.how, best: best[d.id] ? best[d.id].score : null, plays: best[d.id] ? best[d.id].plays : 0 })); }

    function start(id) {
      const drill = drills.find(d => d.id === id);
      if (!drill) return false;
      cur = { drill, runner: drill.create(), view: { phase: 'blocked', message: '' } };
      emit('start');
      return true;
    }
    function stop() { if (!cur) return; cur = null; emit('stop'); }
    function restart() { if (cur) start(cur.drill.id); }

    // call on a timer; does nothing once the drill has ended
    function tick() {
      if (!cur || cur.view.phase === 'done') return;
      const view = cur.runner.feed(getState(), now());
      const was = cur.view;
      cur.view = view;
      if (view.phase === 'done') {
        const r = view.result, id = cur.drill.id, prev = best[id] || { score: 0, plays: 0 };
        view.result.newBest = r.score > prev.score;
        best[id] = { score: Math.max(prev.score, r.score), plays: prev.plays + 1, last: now() };
        persist();
        emit('done');
      } else if (was.phase !== view.phase || was.message !== view.message || view.readout || view.progress != null) emit('update');
    }
    function resetBest() { best = {}; persist(); emit('progress'); }
    function status() {
      if (!cur) return { active: false, drills: list() };
      return { active: true, drill: { id: cur.drill.id, title: cur.drill.title, how: cur.drill.how }, view: cur.view, best: best[cur.drill.id] ? best[cur.drill.id].score : null };
    }
    return { list, start, stop, restart, tick, resetBest, status, on };
  }

  // ---------- browser: panel ----------

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function mountDrills(root) {
    if (!root || root.querySelector('.drills-fab')) return null;
    const C = global.DJControls;
    const rows = () => {
      if (typeof global.djDrillState === 'function') return global.djDrillState();
      return typeof global.djDecks === 'function' ? global.djDecks() : [];
    };
    const getState = () => buildDrillState({ rows, get: id => C.get(id) });
    const session = createDrillSession({ getState });

    const fab = document.createElement('button');
    fab.type = 'button'; fab.className = 'ghost drills-fab'; fab.textContent = 'Drills';
    fab.title = 'Short scored exercises: tempo, beats, crossfader, loops and cues';
    const panel = document.createElement('aside');
    panel.className = 'drills-panel'; panel.hidden = true;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Mixing drills');
    root.append(fab, panel);

    let timer = null;
    function render() {
      const s = session.status();
      if (!s.active) {
        const items = s.drills.map(d => `<button type="button" class="drills-item" data-drill="${esc(d.id)}"><span><b>${esc(d.title)}</b><small>${esc(d.summary)}</small></span>` +
          `<span class="drills-best" title="Best score">${d.best == null ? '-' : d.best}</span></button>`).join('');
        panel.innerHTML = `<header><b>Mixing drills</b><button type="button" class="drills-x" data-d="hide" aria-label="Close the drills">×</button></header>` +
          `<p class="drills-intro">Short, scored exercises. They only watch the desk, and your scores stay in this browser.</p><div class="drills-list">${items}</div>` +
          `<footer><button type="button" data-d="reset">Reset best scores</button></footer>`;
        return;
      }
      const v = s.view;
      let body;
      if (v.phase === 'done') {
        const r = v.result;
        body = `<div class="drills-result" aria-live="polite"><div class="drills-score">${r.score}</div><b>${esc(r.grade)}</b>` +
          (r.newBest ? '<span class="drills-new">New best</span>' : (s.best != null ? `<span class="drills-prev">Best ${s.best}</span>` : '')) +
          `<dl>${r.details.map(d => `<dt>${esc(d.label)}</dt><dd>${esc(d.value)}</dd>`).join('')}</dl></div>`;
      } else {
        const pct = v.progress != null ? Math.round(100 * clamp(v.progress, 0, 1)) : 0;
        body = `<div class="drills-cur" aria-live="polite"><p class="drills-how">${esc(s.drill.how)}</p><p class="drills-msg${v.phase === 'blocked' ? ' wait' : ''}">${esc(v.message || '')}</p>` +
          (v.readout && v.readout.length ? `<dl>${v.readout.map(d => `<dt>${esc(d.label)}</dt><dd>${esc(d.value)}</dd>`).join('')}</dl>` : '') + `</div>` +
          `<div class="drills-bar${v.scoring ? ' scoring' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>`;
      }
      panel.innerHTML = `<header><b>${esc(s.drill.title)}</b><button type="button" class="drills-x" data-d="hide" aria-label="Hide the drills">×</button></header>` + body +
        `<footer>` + (v.phase === 'done' ? `<button type="button" data-d="again">Try again</button>` : `<button type="button" data-d="again">Restart</button>`) + `<button type="button" data-d="quit">All drills</button></footer>`;
    }

    panel.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.drill) session.start(b.dataset.drill);
      else if (b.dataset.d === 'hide') close();
      else if (b.dataset.d === 'again') session.restart();
      else if (b.dataset.d === 'quit') session.stop();
      else if (b.dataset.d === 'reset') session.resetBest();
    });
    function loop() { if (!timer) timer = setInterval(() => session.tick(), 40); }
    function open(id) { panel.hidden = false; fab.setAttribute('aria-expanded', 'true'); if (id) session.start(id); else render(); loop(); }
    function close() { panel.hidden = true; fab.setAttribute('aria-expanded', 'false'); if (timer) { clearInterval(timer); timer = null; } session.stop(); }
    fab.addEventListener('click', () => { if (panel.hidden) open(); else close(); });
    session.on(render);
    render();
    return { open, close, session };
  }

  function boot() {
    const start = root => {
      if (!root || !global.DJControls) return;
      const m = mountDrills(root);
      if (m) global.DJDrills = Object.assign(global.DJDrills || {}, { open: m.open, close: m.close, session: m.session, list: m.session.list });
    };
    document.addEventListener('djdesk:ready', e => start(e.detail && e.detail.root));
    const live = document.getElementById('djRoot');
    if (live && global.DJControls && global.DJControls.has && global.DJControls.has('mixer.crossfader')) start(live);   // desk was ready before this script ran
  }

  const api = { scoreBand, gradeFor, buildDrillState, createDrillSession, DRILLS, BEST_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') { global.DJDrills = api; boot(); }
})(typeof window !== 'undefined' ? window : globalThis);
