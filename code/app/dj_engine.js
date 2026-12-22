/* DJ Desk audio engine. Call initDjDesk(container) once the markup from dj_desk_markup.html is in the page.
   Supports 2 decks (a, b) or 4 decks (a, b, c, d); the desk switches with the deck-count dropdown. */
(function () {
  const DECK_IDS = ['a', 'b', 'c', 'd'];
  let ctx = null, master = null, analyser = null, xfade = null, monitorGain = null, monitorDestination = null, monitorElement = null;
  const BM = window.BeatMatch;
  const TM = window.TrackMatch;
  const DS = window.DeckState;
  const PP = window.PlaybackPerf;
  let playbackMode = PP ? PP.load((() => { try { return localStorage; } catch (e) { return null; } })()) : 'balanced';
  const playbackModeAtStart = playbackMode;
  let syncMaster = null;   // the deck the other decks' Sync buttons follow (null = automatic)
  let decks = null, booted = false, lib = null, beatDensity = 'auto';
  let limiter = null, postMaster = null, micGain = null, cueBus = null, masterToMonitor = null, limiterOn = true, xfPos = 0.5;
  const TEMPO_RANGES = [0.08, 0.16, 0.5];        // tempo fader range: ±8%, ±16%, ±50%
  const BEATJUMP_BEATS = 4;
  const BANDS = ['low', 'mid', 'high'];

  function fmt(s) {
    if (!s || !isFinite(s)) return '0:00';
    return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  }
  function readCues() { try { return JSON.parse(localStorage.getItem('cues') || '{}'); } catch (e) { return {}; } }
  // pad cues: the user's own pads win; empty pads fall back to the track's rekordbox hot cues A-D
  function cuesFor(file) {
    const own = readCues()[file] || {};
    const t = lib && lib.get(file);
    if (!t || !t.rbCues || !t.rbCues.length) return own;
    const out = {};
    t.rbCues.forEach(c => { if (c.kind === 'hot' && c.hotCue >= 1 && c.hotCue <= 4) out[c.hotCue] = c.start; });
    return Object.assign(out, own);
  }
  function saveCue(file, n, sec) {
    const all = readCues();
    all[file] = Object.assign({}, all[file] || {});
    if (sec == null) delete all[file][n]; else all[file][n] = sec;
    try { localStorage.setItem('cues', JSON.stringify(all)); } catch (e) {}
  }
  const CUE_COLORS = ['#ff2e88', '#00e5ff', '#ffb020', '#39ff88'];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // volume faders are in dB: 0 dB is unity (the default), below the bottom is silence, above 0 boosts
  const DB_MIN = -40, DB_MAX = 12;   // fader and meter scale
  const dbToGain = db => db <= DB_MIN ? 0 : Math.pow(10, db / 20);

  // ---- loudness color scale, shared by the waveforms and the VU meters: quiet = green, loud = red ----
  const LEVEL_STOPS = [[0, '#1fbf75'], [0.5, '#39ff88'], [0.72, '#e6f23a'], [0.86, '#ffb020'], [1, '#ff3030']];
  // the meters run from DB_MIN to DB_MAX: the scale spans DB_MIN..0 dB (full scale = red, as on the waveform), and above 0 stays red
  function vuGradient() {
    const at0 = -DB_MIN / (DB_MAX - DB_MIN);
    return 'linear-gradient(to top, ' + LEVEL_STOPS.map(([at, c]) => c + ' ' + (at * at0 * 100).toFixed(1) + '%').join(', ') + ', ' + LEVEL_STOPS[LEVEL_STOPS.length - 1][1] + ' 100%)';
  }
  // vertical gradient for a waveform canvas: green at the center line, red at the top and bottom edges,
  // so the louder a bar is, the further its tips reach into red (the same scale the VU meters climb)
  function levelFill(g, h) {
    const grad = g.createLinearGradient(0, 0, 0, h);
    LEVEL_STOPS.forEach(([at, c]) => { grad.addColorStop(0.5 - at / 2, c); grad.addColorStop(0.5 + at / 2, c); });
    return grad;
  }

  // display text for each control
  const FMT = {
    rate: v => ((v - 1) * 100).toFixed(1) + '%',
    // tempo shift from the original BPM: "+4.2% · +5.4 BPM" (BPM part is "--" with no track BPM)
    shift: (bpm, v) => {
      const sg = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(1);
      const pct = (v - 1) * 100;
      return sg(Number(pct.toFixed(1))) + '% · ' + (bpm ? sg(Number((bpm * (v - 1)).toFixed(1))) : '--') + ' BPM';
    },
    low: v => v.toFixed(1) + ' dB', mid: v => v.toFixed(1) + ' dB', high: v => v.toFixed(1) + ' dB',
    vol: v => Math.round(v * 100) + '%',
    gain: db => (db > 0 ? '+' : '') + db.toFixed(1) + ' dB',
    fader: db => db <= DB_MIN ? '-inf dB' : (db > 0 ? '+' : '') + db.toFixed(1) + ' dB',
    filter: v => Math.abs(v) < 0.02 ? 'Off' : (v < 0 ? 'LP ' : 'HP ') + Math.round(Math.abs(v) * 100) + '%',
    cueMix: v => v < 0.02 ? 'Cue' : v > 0.98 ? 'Master' : Math.round((1 - v) * 100) + '/' + Math.round(v * 100),
  };

  // ---- FX: one selectable effect per deck, driven by one amount knob ----
  const FX_TYPES = ['Filter', 'Echo', 'Reverb', 'Flanger', 'Crush'];

  function impulse(sec) {
    const len = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    return buf;
  }

  function crushCurve(bits) {
    const steps = Math.pow(2, bits) / 2, n = 2048, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.round(x * steps) / steps; }
    return c;
  }

  // each effect: input -> processing -> wet gain -> output. apply(amount) sets its params and returns the dry level.
  function buildEffect(type, input, output) {
    const wet = ctx.createGain(); wet.gain.value = 0;
    wet.connect(output);
    let apply;
    if (type === 'Filter') {
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 1.2;
      input.connect(f); f.connect(wet);
      apply = a => { f.frequency.value = 20000 * Math.pow(180 / 20000, a); wet.gain.value = a > 0.01 ? 1 : 0; return a > 0.01 ? 0 : 1; };
    } else if (type === 'Echo') {
      const d = ctx.createDelay(1.5); d.delayTime.value = 0.375;
      const fb = ctx.createGain(); fb.gain.value = 0.45;
      input.connect(d); d.connect(fb); fb.connect(d); d.connect(wet);
      apply = a => { wet.gain.value = a * 0.8; return 1 - a * 0.5; };
    } else if (type === 'Reverb') {
      const conv = ctx.createConvolver(); conv.buffer = impulse(2.5);
      input.connect(conv); conv.connect(wet);
      apply = a => { wet.gain.value = a; return 1 - a * 0.6; };
    } else if (type === 'Flanger') {
      const d = ctx.createDelay(0.05); d.delayTime.value = 0.003;
      const fb = ctx.createGain(); fb.gain.value = 0.5;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.4;
      const depth = ctx.createGain(); depth.gain.value = 0.002;
      lfo.connect(depth); depth.connect(d.delayTime); lfo.start();
      input.connect(d); d.connect(fb); fb.connect(d); d.connect(wet);
      apply = a => { wet.gain.value = a * 0.9; return 1 - a * 0.4; };
    } else { // Crush: bit reduction from 16 down to 4 bits
      const ws = ctx.createWaveShaper();
      input.connect(ws); ws.connect(wet);
      apply = a => { ws.curve = crushCurve(Math.round(16 - a * 12)); wet.gain.value = a; return 1 - a * 0.8; };
    }
    return { wet, apply };
  }

  function makeDeck(id, root) {
    const audio = new Audio(); audio.preload = 'auto';
    const src = ctx.createMediaElementSource(audio);
    const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 250;
    const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8;
    const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 4000;
    // channel filter: one knob, left sweeps a low-pass down, right sweeps a high-pass up, centre is off
    const lpf = ctx.createBiquadFilter(); lpf.type = 'lowpass'; lpf.frequency.value = 22000; lpf.Q.value = 0.9;
    const hpf = ctx.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = 10; hpf.Q.value = 0.9;
    const fxIn = ctx.createGain();
    const dryG = ctx.createGain(); dryG.gain.value = 1;
    const out = ctx.createGain();
    const cue = ctx.createGain(); cue.gain.value = 0;
    const trim = ctx.createGain();
    const direct = ctx.createGain();   // the unseparated track; muted while stems replace it
    src.connect(direct); direct.connect(trim); trim.connect(low); low.connect(mid); mid.connect(high); high.connect(lpf); lpf.connect(hpf); hpf.connect(fxIn);
    fxIn.connect(dryG); dryG.connect(out); out.connect(xfade[id]); out.connect(cue); cue.connect(cueBus);
    const meter = ctx.createAnalyser(); meter.fftSize = 512; out.connect(meter);   // per-channel VU source
    const fx = {};
    FX_TYPES.forEach(t => { fx[t] = buildEffect(t, fxIn, out); });
    audio.preservesPitch = true;
    const bands = { low, mid, high };
    const deck = { id, root, audio, src, direct, trim, low, cue, cueOn: false, keylock: true, tempoRange: 0.16, cuePt: 0, cuePreview: false,
                   eq: { low: 0, mid: 0, high: 0 }, kill: { low: false, mid: false, high: false }, filterVal: 0, track: null, loop: { inT: null, outT: null, on: false }, holdBase: null,
                   stemOn: false, stemEls: null, stemGains: null, view: { start: 0, zoom: 1 }, panState: null, env: null, envToken: null, quant: 0, hoverX: null,
                   fxType: 'Filter', fxAmount: 0, fx, fxDry: dryG, meter };
    function applyFx() {
      FX_TYPES.forEach(t => { if (t !== deck.fxType) fx[t].wet.gain.value = 0; });
      deck.fxDry.gain.value = fx[deck.fxType].apply(deck.fxAmount);
    }
    deck.setFx = v => { deck.fxAmount = v; applyFx(); };
    deck.setFxType = t => { if (fx[t]) { deck.fxType = t; applyFx(); } };
    // a killed band drops to -40 dB whatever its knob says
    deck.applyEq = band => { bands[band].gain.setTargetAtTime(deck.kill[band] ? -40 : deck.eq[band], ctx.currentTime, 0.01); };
    deck.setKill = (band, on) => { deck.kill[band] = !!on; deck.applyEq(band); };
    deck.setFilter = v => {
      deck.filterVal = v;
      const t = ctx.currentTime;
      if (v < -0.02) { lpf.frequency.setTargetAtTime(20000 * Math.pow(150 / 20000, -v), t, 0.01); hpf.frequency.setTargetAtTime(10, t, 0.01); }
      else if (v > 0.02) { hpf.frequency.setTargetAtTime(20 * Math.pow(9000 / 20, v), t, 0.01); lpf.frequency.setTargetAtTime(22000, t, 0.01); }
      else { lpf.frequency.setTargetAtTime(22000, t, 0.01); hpf.frequency.setTargetAtTime(10, t, 0.01); }
      const q = 0.9 + Math.abs(v) * 2.5;        // a little resonance as the sweep goes further
      lpf.Q.value = q; hpf.Q.value = q;
    };
    deck.set = (name, v) => {
      if (name === 'gain') trim.gain.value = v;   // linear gain
      if (name in bands) { deck.eq[name] = v; deck.applyEq(name); }
      if (name === 'filter') deck.setFilter(v);
      if (name === 'fx') deck.setFx(v);
      if (name === 'vol') out.gain.value = v;
      if (name === 'rate') audio.playbackRate = v;
    };
    return deck;
  }

  function effBpm(deck) { return deck.track && deck.track.bpm ? deck.track.bpm * (deck.autoBase || deck.audio.playbackRate) : null; }

  function updateBpm(deck) {
    const b = effBpm(deck);
    deck.root.querySelector('[data-f=bpm]').textContent = b ? b.toFixed(1) : '--.-';
    const sh = deck.root.querySelector('[data-f=shift]');
    if (sh) sh.textContent = FMT.shift(deck.track && deck.track.bpm, deck.audio.playbackRate);
  }

  // set tempo and keep the tempo fader, readout and BPM in step
  function setRate(deck, rate) {
    rate = clamp(rate, 1 - deck.tempoRange, 1 + deck.tempoRange);
    deck.audio.playbackRate = rate;
    const slider = deck.root.querySelector('input[data-p=rate]');
    slider.min = 1 - deck.tempoRange; slider.max = 1 + deck.tempoRange;
    slider.value = rate;
    if (slider._place) slider._place();
    deck.root.querySelector('[data-f=rateVal]').textContent = FMT.rate(rate);
    updateBpm(deck);
  }

  // cycle the tempo fader range (±8, ±16, ±50%); the current tempo is kept if it fits
  function setTempoRange(deck, range) {
    deck.tempoRange = range;
    const btn = deck.root.querySelector('[data-act=tempoRange]');
    if (btn) btn.textContent = '±' + Math.round(range * 100) + '%';
    setRate(deck, deck.audio.playbackRate);
  }
  function cycleTempoRange(deck) {
    const i = TEMPO_RANGES.indexOf(deck.tempoRange);
    setTempoRange(deck, TEMPO_RANGES[(i + 1) % TEMPO_RANGES.length]);
  }

  // key lock: keep the musical key when the tempo changes (off = vinyl-style pitch follows tempo)
  function setKeylock(deck, on) {
    deck.keylock = !!on;
    deck.audio.preservesPitch = deck.keylock;
    Object.values(deck.stemEls || {}).forEach(el => { el.preservesPitch = deck.keylock; });
    const btn = deck.root.querySelector('[data-act=keylock]');
    if (btn) btn.classList.toggle('on', deck.keylock);
  }

  // temporary pitch bend for hold buttons and MIDI jog wheels; release returns to the fader tempo
  function bendStart(deck, factor) {
    if (deck.holdBase == null) deck.holdBase = deck.audio.playbackRate;
    deck.audio.playbackRate = deck.holdBase * factor;
  }
  function bendEnd(deck) {
    if (deck.holdBase != null) { deck.audio.playbackRate = deck.holdBase; deck.holdBase = null; updateBpm(deck); }
  }
  // a jog wheel on a controller: scrubs while paused, bends the tempo while playing
  function jogTurn(deck, delta) {
    if (!deck.track || !deck.audio.duration) return;
    if (deck.audio.paused) { nudge(deck, delta * 0.01); return; }
    bendStart(deck, 1 + clamp(delta * 0.004, -0.25, 0.25));
    clearTimeout(deck.jogTimer);
    deck.jogTimer = setTimeout(() => bendEnd(deck), 90);
  }

  function bpmAdjust(deck, delta) {
    const b = effBpm(deck);
    if (!b) return;
    setRate(deck, (b + delta) / deck.track.bpm);
  }

  function nudge(deck, seconds) {
    const el = deck.audio;
    if (!el.duration) return;
    el.currentTime = clamp(el.currentTime + seconds, 0, el.duration);
  }

  // waveform peaks, bands and the beat grid live in tracks_data/<no>.json and are fetched when a track is first used
  function loadTrackData(t) {
    if (!t) return null;
    // tracks imported from a rekordbox USB read their ANLZ analysis (beat grid, cues, waveform) instead
    if (t.enrich) {
      if (!t._td) t._td = t.enrich(t).catch(e => { console.warn('rekordbox analysis', e); }).then(() => t);
      return t._td;
    }
    if (t.no == null) return Promise.resolve(t);
    if (!t._td) {
      t._td = fetch('tracks_data/' + t.no + '.json', { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(d => {
          // a rekordbox beat grid (usually hand-checked) wins over the library's own estimate
          if (d) { if (d.peaks) t.wave = { peaks: d.peaks, bands: d.bands || [] }; if (!t.rbGrid) t.beats = d.beats || []; }
          return t;
        })
        .catch(() => t);
    }
    return t._td;
  }
  window.djTrackData = loadTrackData;

  // ---- scratch wheel: drag to move the playhead; short bursts of audio play at the drag speed ----
  const JOG_SEC_PER_TURN = 1.8;
  function setupJog(deck) {
    const jog = deck.root.querySelector('[data-f=jog]');
    if (!jog) return;
    const el = deck.audio;
    let drag = null;
    const angleOf = ev => {
      const r = jog.getBoundingClientRect();
      return Math.atan2(ev.clientY - (r.top + r.height / 2), ev.clientX - (r.left + r.width / 2));
    };
    jog.addEventListener('pointerdown', ev => {
      if (!el.duration) return;
      jog.setPointerCapture(ev.pointerId);
      drag = { last: angleOf(ev), t: performance.now(), wasPlaying: !el.paused, rate: el.playbackRate, pitch: el.preservesPitch, timer: null };
      deck.scratching = true; deck.scratchWasPlaying = drag.wasPlaying;
      el.preservesPitch = false;      // scratching should change pitch with speed
      el.pause();
      jog.classList.add('grab');
    });
    jog.addEventListener('pointermove', ev => {
      if (!drag) return;
      const a = angleOf(ev);
      let d = a - drag.last;
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      drag.last = a;
      const now = performance.now(), ms = Math.max(1, now - drag.t);
      drag.t = now;
      const dt = d / (2 * Math.PI) * JOG_SEC_PER_TURN;
      el.currentTime = clamp(el.currentTime + dt, 0, el.duration);
      el.playbackRate = clamp(Math.abs(dt) / (ms / 1000), 0.0625, 4);
      if (dt > 0 || Math.abs(dt) > 0) el.play().catch(() => {});
      clearTimeout(drag.timer);
      drag.timer = setTimeout(() => el.pause(), 70);   // silent when the wheel stops
    });
    const end = () => {
      if (!drag) return;
      clearTimeout(drag.timer);
      el.playbackRate = drag.rate;
      el.preservesPitch = deck.keylock;
      deck.scratching = false;
      jog.classList.remove('grab');
      if (drag.wasPlaying) el.play().catch(() => {}); else el.pause();
      drag = null;
    };
    jog.addEventListener('pointerup', end);
    jog.addEventListener('pointercancel', end);
    jog.addEventListener('lostpointercapture', end);
  }
  function spinJog(deck) {
    const disc = deck.root.querySelector('.jog-disc');
    if (!disc || !deck.audio.duration) return;
    disc.style.transform = 'rotate(' + (((deck.audio.currentTime / JOG_SEC_PER_TURN) % 1) * 360).toFixed(1) + 'deg)';
  }

  // which deck a deck's Sync button follows: the chosen master, otherwise the other deck that is playing (or loaded)
  function syncSource(id) {
    if (syncMaster) return syncMaster === id ? null : decks[syncMaster];
    const others = DECK_IDS.filter(x => x !== id && decks[x].track);
    const four = document.querySelector('.dj-desk.four');
    const pool = others.filter(x => four || x === 'a' || x === 'b');
    const pick = pool.find(x => !decks[x].audio.paused) || pool[0];
    return pick ? decks[pick] : null;
  }
  function refreshMasterUi() {
    DECK_IDS.forEach(x => {
      const r = decks[x].root, m = r.querySelector('[data-act=master]'), sy = r.querySelector('[data-act=sync]');
      if (m) m.classList.toggle('on', syncMaster === x);
      if (sy) {
        sy.disabled = syncMaster === x;
        sy.title = syncMaster === x ? 'This deck is the sync master: the other decks follow it' : (syncMaster ? 'Match this deck to the sync master (deck ' + syncMaster.toUpperCase() + ')' : "Match this deck to the other deck's tempo");
      }
    });
  }

  // ---- auto beat match: while on and playing, the deck follows the sync source's tempo and keeps its beats on the source's beats ----
  // The tempo fader is set to the matched tempo; small speed pushes (deck.autoBase = the fader tempo) pull the phase in.
  function setAutoSync(deck, on) {
    deck.auto = !!on;
    if (!deck.auto) releaseAuto(deck);
    const b = deck.root.querySelector('[data-act=autoSync]');
    if (b) b.classList.toggle('on', deck.auto);
    deck.autoJump = deck.auto && !deck.audio.paused;   // engaged mid-play: pull in gradually, no jump
    updateAutoUi(deck, null);
  }
  function releaseAuto(deck) {
    if (deck.autoBase) { deck.audio.playbackRate = deck.autoBase; deck.autoBase = null; }
  }
  function updateAutoUi(deck, st) {
    const el = deck.root.querySelector('[data-f=syncState]'), b = deck.root.querySelector('[data-act=autoSync]');
    st = st || BM.syncState({ enabled: deck.auto, hasSource: false });
    const text = { off: 'Auto off', wait: 'Auto: waiting for a playing deck', tempo: 'Auto: tempo matched, no beat grid',
                   syncing: 'Auto: syncing…', locked: 'Auto: locked' }[st.state];
    const ms = st.ms != null ? ' (' + (st.ms >= 0 ? '+' : '') + st.ms.toFixed(0) + ' ms)' : '';
    if (el && (el.dataset.state !== st.state || st.state === 'syncing' || st.state === 'locked')) {
      el.dataset.state = st.state; el.textContent = text + (st.state === 'syncing' || st.state === 'locked' ? ms : '');
    }
    if (b) b.dataset.state = st.state;
  }
  function autoSyncTick(deck) {
    if (!deck.auto) return;
    const src = syncSource(deck.id);
    const live = src && src !== deck && !src.audio.paused && src.track && src.track.bpm && deck.track && deck.track.bpm;
    if (!live || deck.audio.paused || deck.holdBase != null || deck.scratching) {
      releaseAuto(deck); deck.autoJump = false;
      updateAutoUi(deck, BM.syncState({ enabled: true, hasSource: !!live }));
      return;
    }
    // tempo: the fader follows the source's played tempo
    const rate = BM.tempoRate(effBpm(src), deck.track.bpm);
    const base = clamp(rate, 1 - deck.tempoRange, 1 + deck.tempoRange);
    if (Math.abs(base - (deck.autoBase || deck.audio.playbackRate)) > 1e-4) setRate(deck, base);
    deck.autoBase = base;
    const spb = 60 / deck.track.bpm;
    const err = BM.phaseError(src.track.beats, src.audio.currentTime, deck.track.beats, deck.audio.currentTime);
    if (err != null) {
      // right after play starts, or after a seek, step onto the beat at once instead of drifting there
      if (!deck.autoJump) {
        deck.autoJump = true;
        if (Math.abs(err * spb) > 0.02) {
          deck.audio.currentTime = clamp(deck.audio.currentTime + BM.jumpSeconds(err, spb), 0, deck.audio.duration || Infinity);
          updateAutoUi(deck, BM.syncState({ enabled: true, hasSource: true, errBeats: 0, secPerBeat: spb }));
          return;
        }
      }
      deck.audio.playbackRate = base * BM.correctionFactor(err, spb);
    } else {
      deck.audio.playbackRate = base;
    }
    updateAutoUi(deck, BM.syncState({ enabled: true, hasSource: true, errBeats: err, secPerBeat: spb }));
  }

  // ---- autofill: load the best matched next track onto a deck (never starts playback) ----
  const usedTracks = TM ? TM.createUsed((() => { try { return localStorage; } catch (e) { return null; } })(), 'djUsedTracks') : null;   // tracks already used this show; never auto-picked again until reset
  function autofill(deck) {
    const why = deck.root.querySelector('[data-f=fillWhy]');
    const say = (text, state) => { if (why) { why.textContent = text; why.title = text; why.dataset.state = state || ''; } };
    if (!TM || !lib) return null;
    if (!deck.audio.paused) { say('Autofill: this deck is playing', 'warn'); return null; }
    // what to match: the deck we would mix against (master, else the playing one), else any loaded deck, else this deck's own track
    const src = syncSource(deck.id);
    const refDeck = (src && src.track) ? src : DECK_IDS.map(x => decks[x]).find(d => d !== deck && d.track) || (deck.track ? deck : null);
    if (!refDeck) { say('Autofill: load a track on a deck first', 'warn'); return null; }
    const onDecks = new Set(DECK_IDS.map(x => decks[x].track && decks[x].track.file).filter(Boolean));
    const exclude = new Set([...onDecks, ...usedTracks.files()]);
    const refBpm = effBpm(refDeck);
    const res = TM.pick(refDeck.track, [...lib.values()], { exclude, refBpm });
    if (!res) { say('Autofill: every track has been used this show. Reset the show in Settings to reuse them.', 'warn'); return null; }
    load(lib, deck, res.track.file);
    say('Autofill: ' + (res.track.artist || '') + ' – ' + (res.track.track || '') + ' · ' + Math.round(res.score * 100) + '% · ' + res.why +
        ' (vs ' + (refDeck.track.track || refDeck.track.file) + ')', 'ok');
    return res;
  }

  // Preload what Autofill is likely to pick for the playing deck. It runs only while a deck plays and never changes the show.
  let preloadFor = null;
  function preloadNext() {
    if (!TM || !lib || !usedTracks || document.hidden) return;
    const playing = DECK_IDS.map(x => decks[x]).find(d => d.track && !d.audio.paused);
    if (!playing || preloadFor === playing.track.file) return;
    preloadFor = playing.track.file;
    const onDecks = new Set(DECK_IDS.map(x => decks[x].track && decks[x].track.file).filter(Boolean));
    const res = TM.pick(playing.track, [...lib.values()], { exclude: new Set([...onDecks, ...usedTracks.files()]), refBpm: effBpm(playing) });
    if (res && res.track) preloadTrack(res.track.file);
  }

  // ---- random: load a random track onto a deck (never starts playback) ----
  function randomFill(deck) {
    const why = deck.root.querySelector('[data-f=fillWhy]');
    const say = (text, state) => { if (why) { why.textContent = text; why.title = text; why.dataset.state = state || ''; } };
    if (!TM || !lib) return null;
    if (!deck.audio.paused) { say('Random: this deck is playing', 'warn'); return null; }
    const onDecks = new Set(DECK_IDS.map(x => decks[x].track && decks[x].track.file).filter(Boolean));
    const all = [...lib.values()];
    const t = TM.random(all, { exclude: new Set([...onDecks, ...usedTracks.files()]) });
    if (!t) { say('Random: every track has been used this show. Reset the show in Settings to reuse them.', 'warn'); return null; }
    load(lib, deck, t.file);
    say('Random: ' + (t.artist || '') + ' – ' + (t.track || ''), 'ok');
    return t;
  }

  function load(byFile, deck, file) {
    const t = byFile.get(file); if (!t) return;
    if (usedTracks) usedTracks.add(file);
    deck.autoBase = null; deck.autoJump = false;
    { const w = deck.root.querySelector('[data-f=fillWhy]'); if (w) w.textContent = ''; }
    if (deck.stemOn) disableStems(deck);
    deck.view = { start: 0, zoom: 1 };
    deck.track = t;
    const td = loadTrackData(t);
    if (t.enrich && td) td.then(() => { if (deck.track === t) { refreshPads(deck); updateBpm(deck); } });
    deck.loop = { inT: null, outT: null, on: false };
    deck.cuePt = 0; deck.cuePreview = false;
    const url = t.url || encodeURIComponent(file);   // imported tracks bring a blob: URL
    // a preloaded or recently played track plays from memory, so a slow disk cannot starve the player
    const cached = trackBlobs && trackBlobs.get(url);
    const oldBlobUrl = deck.blobUrl; deck.blobUrl = null;
    if (cached) deck.blobUrl = URL.createObjectURL(cached);
    deck.audio.src = deck.blobUrl || url;
    deck.audio.load();
    if (oldBlobUrl) URL.revokeObjectURL(oldBlobUrl);
    loadEnvelope(deck, url);
    const root = deck.root;
    root.querySelector('[data-f=name]').textContent = (t.artist || '') + ' – ' + (t.track || '');
    const artEl = root.querySelector('[data-f=art]');
    if (artEl) { if (t.art) { artEl.src = t.art; artEl.title = t.artKind === 'thumbnail' ? 'Video thumbnail' : 'Album cover'; artEl.hidden = false; } else { artEl.removeAttribute('src'); artEl.hidden = true; } }
    const pick = root.querySelector('select.trackpick'); if (pick) pick.value = file;   // the picker shows the loaded track
    const mix = t.camelot ? ' · Camelot ' + t.camelot + ' · mixes with ' + (t.compatible || []).slice(1).join(', ') : '';
    root.querySelector('[data-f=sub]').textContent = [t.family, t.style, t.key].filter(Boolean).join(' · ') + mix;
    const pads = root.querySelector('.pads'); pads.innerHTML = '';
    [1, 2, 3, 4].forEach(n => {
      const b = document.createElement('button'); b.className = 'pad'; b.dataset.n = n; b.textContent = n;
      b.title = 'Hot cue ' + n + ': click to set it at the playhead, or to jump to it once set. Right-click to clear.';
      b.addEventListener('click', () => padClick(deck, n));
      b.addEventListener('contextmenu', e => { e.preventDefault(); saveCue(file, n, null); refreshPads(deck); });
      pads.appendChild(b);
    });
    refreshPads(deck);
    refreshLoop(deck);
    updateBpm(deck);
  }

  function refreshPads(deck) {
    const c = deck.track ? cuesFor(deck.track.file) : {};
    deck.root.querySelectorAll('.pad').forEach(b => {
      const n = Number(b.dataset.n), set = c[n] !== undefined;
      b.classList.toggle('set', set);
      b.style.background = set ? CUE_COLORS[n - 1] : 'transparent';
      b.style.borderColor = CUE_COLORS[n - 1];
    });
  }

  function padClick(deck, n) {
    if (!deck.track) return;
    const c = cuesFor(deck.track.file);
    if (c[n] !== undefined) deck.audio.currentTime = c[n];
    else { saveCue(deck.track.file, n, +snapTime(deck, deck.audio.currentTime).toFixed(3)); refreshPads(deck); }
  }

  function togglePlay(deck) {
    if (!deck.track) return;
    if (ctx.state === 'suspended') ctx.resume();
    if (deck.cuePreview) { deck.cuePreview = false; return; }   // play during a cue preview keeps it playing
    if (deck.audio.paused) {
      // quantized play: start on the nearest grid step (set by the deck's quantize select); off leaves the playhead alone
      if (deck.quant) deck.audio.currentTime = snapTime(deck, deck.audio.currentTime);
      deck.audio.play();
    } else deck.audio.pause();
  }

  // CUE (CDJ style): while playing, jump back to the cue point and stop. While stopped on the cue point,
  // hold to preview from it. While stopped anywhere else, set the cue point there.
  function cueDown(deck) {
    if (!deck.track) return;
    if (ctx.state === 'suspended') ctx.resume();
    const el = deck.audio;
    if (!el.paused) { el.pause(); el.currentTime = deck.cuePt; return; }
    if (Math.abs(el.currentTime - deck.cuePt) < 0.05) { deck.cuePreview = true; el.play(); return; }
    deck.cuePt = snapToBeat(deck, el.currentTime);
    el.currentTime = deck.cuePt;
  }
  function cueUp(deck) {
    if (!deck.cuePreview) return;
    deck.cuePreview = false;
    deck.audio.pause();
    deck.audio.currentTime = deck.cuePt;
  }
  // snap to a beat-grid line if one is within 60 ms
  function snapToBeat(deck, sec) {
    const beats = (deck.track && deck.track.beats) || [];
    let best = sec, dist = 0.06;
    for (const b of beats) { const d = Math.abs(b - sec); if (d < dist) { dist = d; best = b; } }
    return +best.toFixed(3);
  }
  function toggleMonitorCue(deck) {
    deck.cueOn = !deck.cueOn;
    deck.cue.gain.setTargetAtTime(deck.cueOn ? 1 : 0, ctx.currentTime, 0.015);
  }

  // ---- looping ----
  function refreshLoop(deck) {
    const L = deck.loop, btn = deck.root.querySelector('[data-f=loopBtn]');
    btn.classList.toggle('on', !!(L.on && L.inT != null && L.outT != null));
    btn.textContent = L.on ? 'Loop on' : 'Loop off';
  }
  function loopIn(deck) {
    if (!deck.track) return;
    deck.loop.inT = +snapTime(deck, deck.audio.currentTime).toFixed(3);
    if (deck.loop.outT != null && deck.loop.outT <= deck.loop.inT) deck.loop.outT = null;
    refreshLoop(deck);
  }
  function loopOut(deck) {
    const L = deck.loop;
    if (!deck.track || L.inT == null) return;
    const t = +snapTime(deck, deck.audio.currentTime).toFixed(3);
    if (t > L.inT) { L.outT = t; L.on = true; }
    refreshLoop(deck);
  }
  // seconds of track time per beat. Uses the track's own BPM, not the played tempo:
  // currentTime is track time, so the loop length must not shrink when the deck is sped up
  function beatSec(deck) { return deck.track && deck.track.bpm ? 60 / deck.track.bpm : null; }
  function loopBeats(deck, beats) {
    const spb = beatSec(deck);
    if (!deck.track || !spb) return;
    const L = deck.loop;
    L.inT = +snapTime(deck, deck.audio.currentTime).toFixed(3);
    // with quantize on, the loop end follows the detected beats; otherwise it is the BPM length
    const grid = deck.quant && deck.track.beats && deck.track.beats.length > 1 ? deck.track.beats : null;
    L.outT = +(grid ? beatTime(grid, beatPos(grid, L.inT) + beats) : L.inT + beats * spb).toFixed(3);
    L.on = true;
    refreshLoop(deck);
  }
  function loopToggle(deck) {
    const L = deck.loop;
    if (L.inT == null || L.outT == null) return;
    L.on = !L.on;
    refreshLoop(deck);
  }
  function loopResize(deck, factor) {
    const L = deck.loop;
    if (L.inT == null || L.outT == null) return;
    const len = (L.outT - L.inT) * factor;
    if (len < 0.03 || len > 120) return;
    L.outT = +(L.inT + len).toFixed(3);
    if (L.on && deck.audio.currentTime > L.outT) deck.audio.currentTime = L.inT;
    refreshLoop(deck);
  }
  // jump by whole beats; an active loop moves with the playhead
  function beatJump(deck, beats) {
    const spb = beatSec(deck), el = deck.audio;
    if (!spb || !el.duration) return;
    const d = beats * spb, L = deck.loop;
    const target = clamp(el.currentTime + d, 0, el.duration);
    if (L.on && L.inT != null && L.outT != null) { L.inT = +(L.inT + d).toFixed(3); L.outT = +(L.outT + d).toFixed(3); }
    el.currentTime = target;
  }
  function loopClear(deck) {
    deck.loop = { inT: null, outT: null, on: false };
    refreshLoop(deck);
  }
  function enforceLoop(deck) {
    const L = deck.loop;
    if (L.on && L.inT != null && L.outT != null && !deck.audio.paused && deck.audio.currentTime >= L.outT) {
      deck.audio.currentTime = L.inT;
    }
  }

  // ---- waveform data: the precomputed peaks show at once, then the decoded audio replaces them with a fine envelope ----
  const ENV_BIN = 64;          // samples per finest envelope bin (about 1.5 ms at 44.1 kHz)
  const MAX_ZOOM_FINE = 512, MAX_ZOOM_COARSE = 32;

  // ---- track bytes and envelopes: fetched once, kept in memory, built off the main thread ----
  // One download feeds both the waveform and (when the track is loaded again or was preloaded) playback from memory.
  const trackBlobs = PP ? PP.createLru(256 * 1024 * 1024) : null;   // url -> Blob, about 256 MB of recent and preloaded tracks
  const envCache = PP ? PP.createLru(Infinity, 8) : null;           // url -> envelope, the last 8 tracks
  const blobInflight = new Map(), envInflight = new Map();
  let envWorker = null, envJobs = new Map(), envJobId = 0, envChain = Promise.resolve();

  function playbackSettings() { return PP ? PP.settings(playbackMode) : { envelope: true }; }

  function getTrackBlob(url) {
    if (!trackBlobs || /^blob:/.test(url)) return Promise.resolve(null);
    const hit = trackBlobs.get(url);
    if (hit) return Promise.resolve(hit);
    if (blobInflight.has(url)) return blobInflight.get(url);
    const p = fetch(url).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then(b => { trackBlobs.set(url, b, b.size); return b; })
      .finally(() => blobInflight.delete(url));
    blobInflight.set(url, p);
    return p;
  }

  function getEnvWorker() {
    if (envWorker !== null) return envWorker || null;
    try {
      envWorker = new Worker('envelope_worker.js');
      envWorker.onmessage = e => {
        const job = envJobs.get(e.data.id); envJobs.delete(e.data.id);
        if (job) e.data.error ? job.reject(new Error(e.data.error)) : job.resolve(e.data.env);
      };
      envWorker.onerror = () => { envJobs.forEach(j => j.reject(new Error('worker failed'))); envJobs.clear(); envWorker = false; };
    } catch (e) { envWorker = false; }
    return envWorker || null;
  }
  function buildEnvelope(chs) {
    const w = getEnvWorker();
    if (!w) return window.EnvelopeBuild.build(chs, 0, () => new Promise(r => setTimeout(r)));   // no worker: build on the main thread in slices
    return new Promise((resolve, reject) => {
      const id = ++envJobId;
      envJobs.set(id, { resolve, reject });
      w.postMessage({ id, chs }, chs.map(c => c.buffer));
    }).catch(() => window.EnvelopeBuild.build(chs, 0, () => new Promise(r => setTimeout(r))));
  }

  const whenIdle = () => new Promise(r => (window.requestIdleCallback ? window.requestIdleCallback(() => r(), { timeout: 2000 }) : setTimeout(r, 300)));

  // Decode one track and build its envelope. Jobs run one at a time and wait for an idle moment, so they never pile up
  // or compete with playback. `stillWanted` lets a job be skipped if the deck has moved on to another track.
  function computeEnvelope(url, stillWanted) {
    const hit = envCache && envCache.get(url);
    if (hit) return Promise.resolve(hit);
    if (envInflight.has(url)) return envInflight.get(url);
    const job = envChain.then(async () => {
      if (stillWanted && !stillWanted()) return null;
      const again = envCache.get(url); if (again) return again;
      await whenIdle();
      if (stillWanted && !stillWanted()) return null;
      const blob = await getTrackBlob(url);
      if (stillWanted && !stillWanted()) return null;
      const ab = await ctx.decodeAudioData(await blob.arrayBuffer());
      const chs = [];
      for (let c = 0; c < ab.numberOfChannels; c++) chs.push(ab.getChannelData(c).slice());   // copies, so the worker can take them
      const env = await buildEnvelope(chs);
      envCache.set(url, env, 0);
      return env;
    });
    const guarded = job.catch(() => null).finally(() => envInflight.delete(url));
    envChain = guarded;
    envInflight.set(url, guarded);
    return guarded;
  }

  async function loadEnvelope(deck, url) {
    const token = deck.envToken = {};
    deck.env = null;
    if (!playbackSettings().envelope || !trackBlobs) return;   // Safe mode keeps the precomputed peaks
    const env = await computeEnvelope(url, () => deck.envToken === token);
    if (env && deck.envToken === token) { deck.env = env; return; }
    // the job we joined was for an earlier load of another track and skipped itself: ask again
    if (!env && deck.envToken === token) { const again = await computeEnvelope(url, () => deck.envToken === token); if (again && deck.envToken === token) deck.env = again; }
  }

  // Preload the next track: its file goes into memory now, then its envelope when the browser is idle.
  function preloadTrack(file) {
    const t = lib && lib.get(file);
    if (!t || !trackBlobs) return;
    const url = t.url || encodeURIComponent(file);
    if (/^blob:/.test(url) || trackBlobs.has(url)) { if (playbackSettings().envelope) computeEnvelope(url); return; }
    getTrackBlob(url).then(() => { if (playbackSettings().envelope) computeEnvelope(url); }).catch(() => {});
    if (typeof loadTrackData === 'function') loadTrackData(t);   // beat grid and peaks too
  }
  window.djPreload = preloadTrack;

  // draw the slice f0..f1 (fractions of the track) across the canvas as a mirrored waveform: a dim peak outline (min/max),
  // a bright RMS body inside it, and a center line. The part before `pos` is played (bright). Colors follow the loudness scale.
  function drawBody(g, deck, w, h, f0, f1, pos, pad) {
    const WS = window.WaveformShape;
    const mid = h / 2, amp = h / 2 - pad, env = deck.env;
    const dpr = window.devicePixelRatio || 1, cols = Math.max(1, Math.round(w * dpr)), cw = w / cols;
    const playedX = (pos - f0) / (f1 - f0) * w;
    const d = env ? WS.columnsFromEnvelope(env, f0, f1, cols) : WS.columnsFromPeaks(deck.track.wave.peaks, f0, f1, cols);
    const hi = WS.smooth(d.hi), lo = WS.smooth(d.lo), rms = WS.smooth(d.rms);
    const fill = levelFill(g, h);
    // filled outline over columns [x0, x1) from the given upper and lower series (scaled by k)
    const trace = (x0, x1, up, dn, k) => {
      g.beginPath();
      let started = false;
      for (let x = x0; x < x1; x++) { if (!d.has[x]) continue; const px = (x + 0.5) * cw; if (!started) { g.moveTo(px, mid - up[x] * k * amp); started = true; } else g.lineTo(px, mid - up[x] * k * amp); }
      for (let x = x1 - 1; x >= x0; x--) { if (!d.has[x]) continue; g.lineTo((x + 0.5) * cw, mid - dn[x] * k * amp); }
      g.closePath(); g.fill();
    };
    const neg = a => a.map(v => -v);
    const lowRms = neg(rms);
    const split = clamp(Math.round(playedX / cw), 0, cols);
    // played part full strength, the rest dimmed
    [[0, split, 1], [split, cols, 0.4]].forEach(([x0, x1, al]) => {
      if (x1 <= x0) return;
      g.fillStyle = fill;
      g.globalAlpha = al * 0.45; trace(x0, x1, hi, lo, 1);          // peak outline
      g.globalAlpha = al; trace(x0, x1, rms, lowRms, 1);              // RMS body
    });
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(255,255,255,.18)';
    g.fillRect(0, mid - 0.5, w, 1);
  }

  // ---- beat grid helpers (beat 0 is taken as the first downbeat; 4 beats a bar) ----
  const GRID = [1, 4, 16, 64];   // beat, bar, phrase (4 bars), section (16 bars)
  function beatPos(beats, sec) {   // fractional beat index of a time, extrapolating past the ends
    const n = beats.length;
    if (n < 2) return null;
    if (sec <= beats[0]) return (sec - beats[0]) / (beats[1] - beats[0]);
    if (sec >= beats[n - 1]) return n - 1 + (sec - beats[n - 1]) / (beats[n - 1] - beats[n - 2]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= sec) lo = m; else hi = m; }
    return lo + (sec - beats[lo]) / (beats[lo + 1] - beats[lo]);
  }
  function beatTime(beats, b) {   // inverse of beatPos
    const n = beats.length;
    if (b <= 0) return beats[0] + b * (beats[1] - beats[0]);
    if (b >= n - 1) return beats[n - 1] + (b - n + 1) * (beats[n - 1] - beats[n - 2]);
    const i = Math.floor(b);
    return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
  }

  // quantize: snap a time to the deck's grid (0 = off; otherwise a step in beats)
  function snapTime(deck, sec) {
    return BM.snapToGrid(deck.track && deck.track.beats, sec, deck.quant);
  }

  // ruler-style grid: longer, brighter ticks for bars, phrases and sections; finer levels drop out as they crowd
  function drawGrid(g, t, dur, xOf, w, h, zoom) {
    const beats = t.beats || [];
    if (beats.length < 2) return;
    const beatPx = (beats[beats.length - 1] - beats[0]) / (beats.length - 1) / dur * zoom * w;
    const minSp = beatDensity === 'low' ? 30 : beatDensity === 'medium' ? 18 : beatDensity === 'high' ? 8 : 14;
    let lo = 0;
    while (lo < GRID.length - 1 && beatPx * GRID[lo] < minSp) lo++;
    const TICK = [0.1, 0.2, 0.32, 0.5];
    const INK = ['rgba(255,255,255,.35)', 'rgba(255,255,255,.7)', 'rgba(255,190,90,.9)', '#ff9f1c'];
    const LINE = [0, 0.07, 0.14, 0.28];
    const labelEvery = GRID.find(s => s >= 4 && beatPx * s >= 34) || 64;
    const k0 = Math.max(0, Math.floor(beatPos(beats, V0(xOf, w, dur, 0)) - 1));
    g.font = '9px Consolas, monospace';
    for (let k = k0; k < beats.length; k++) {
      const x = xOf(beats[k] / dur);
      if (x > w + 1) break;
      if (x < -1) continue;
      let lvl = 0;
      while (lvl < GRID.length - 1 && k % GRID[lvl + 1] === 0) lvl++;
      if (lvl < lo) continue;
      const lw = lvl >= 2 ? 1.5 : 1;
      if (LINE[lvl]) { g.fillStyle = 'rgba(255,255,255,' + LINE[lvl] + ')'; g.fillRect(x, 0, 1, h); }
      g.fillStyle = INK[lvl];
      g.fillRect(x, 0, lw, h * TICK[lvl]);
      g.fillRect(x, h - h * TICK[lvl], lw, h * TICK[lvl]);
      if (k % labelEvery === 0) { g.fillStyle = 'rgba(255,255,255,.6)'; g.fillText(String(k / 4 + 1), x + 3, h - 3); }
    }
  }
  // the track time at canvas x (inverse of xOf), used to find the first visible beat
  function V0(xOf, w, dur, x) { const a = xOf(0), b = xOf(1); return (x - a) / (b - a) * dur; }

  // ---- waveforms: overview (whole track) and zoomed view with beat grid, loop, cues, playhead ----
  function drawOverview(deck) {
    const c = deck.root.querySelector('canvas.overview');
    if (!c) return;
    const { g, w, h } = fit(c);
    const t = deck.track, dur = deck.audio.duration || 0;
    if (!t || !dur || (!deck.env && !(t.wave && t.wave.peaks))) return;
    const pos = deck.audio.currentTime / dur;
    const L = deck.loop;
    if (L.inT != null && L.outT != null) {
      g.fillStyle = 'rgba(255,159,28,.25)';
      g.fillRect((L.inT / dur) * w, 0, ((L.outT - L.inT) / dur) * w, h);
    }
    drawBody(g, deck, w, h, 0, 1, pos, 2);
    // the zoomed window, outlined
    const V = deck.view;
    if (V.zoom > 1) { g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1; g.strokeRect(V.start * w + 0.5, 0.5, w / V.zoom - 1, h - 1); }
    g.fillStyle = '#ffffff'; g.fillRect(pos * w - 0.75, 0, 1.5, h);
  }

  function drawWave(deck) {
    const c = deck.root.querySelector('canvas.wave');
    const { g, w, h } = fit(c);
    const t = deck.track, dur = deck.audio.duration || 0;
    if (!t || !dur || (!deck.env && !(t.wave && t.wave.peaks))) return;
    const pos = deck.audio.currentTime / dur;
    const V = deck.view;
    if (V.zoom > maxZoom(deck)) { V.zoom = maxZoom(deck); clampView(deck); }
    const span = 1 / V.zoom;
    // follow the playhead while playing zoomed in (not while the user is panning)
    if (deck.viewHold && pos >= V.start && pos <= V.start + span) deck.viewHold = false;   // playhead is back in view: follow again
    if (!deck.audio.paused && !deck.panState && !deck.viewHold && V.zoom > 1 && (pos < V.start || pos > V.start + span)) {
      V.start = pos - span * 0.2;
      clampView(deck);
    }
    const xOf = f => (f - V.start) * V.zoom * w;
    const L = deck.loop;
    if (L.inT != null && L.outT != null) {
      g.fillStyle = L.on ? 'rgba(255,159,28,.22)' : 'rgba(255,159,28,.08)';
      g.fillRect(xOf(L.inT / dur), 0, (L.outT - L.inT) / dur * V.zoom * w, h);
    }
    drawGrid(g, t, dur, xOf, w, h, V.zoom);
    drawBody(g, deck, w, h, V.start, V.start + span, pos, 4);
    (t.phrases || []).forEach(ph => {
      if (ph.time == null) return;
      const x = xOf(ph.time / dur);
      if (x < 0 || x > w) return;
      g.fillStyle = 'rgba(57,255,136,.55)'; g.fillRect(x, h - 12, 1, 12);
      g.font = '10px sans-serif'; g.fillText(ph.label, x + 3, h - 3);
    });
    (t.rbCues || []).forEach(c => {
      if (c.kind !== 'memory') return;
      const x = xOf(c.start / dur);
      if (x < -6 || x > w + 6) return;
      g.fillStyle = c.color || '#ff9f1c';
      g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 5, 0); g.lineTo(x, 7); g.fill();
    });
    Object.entries(cuesFor(t.file)).forEach(([n, sec]) => {
      const x = xOf(sec / dur);
      if (x < 0 || x > w) return;
      g.fillStyle = CUE_COLORS[(Number(n) - 1) % 4]; g.fillRect(x, 0, 2, h);
      g.font = 'bold 11px sans-serif'; g.fillText(n, x + 3, 11);
    });
    // with quantize on, show where a click would land
    if (deck.quant && deck.hoverX != null && !deck.panState) {
      const x = xOf(snapTime(deck, (V.start + deck.hoverX / V.zoom) * dur) / dur);
      g.fillStyle = 'rgba(0,229,255,.8)';
      for (let y = 0; y < h; y += 6) g.fillRect(x - 0.5, y, 1, 3);
    }
    const cx = xOf(deck.cuePt / dur);
    if (cx >= 0 && cx <= w) {
      g.fillStyle = '#ffb020';
      g.beginPath(); g.moveTo(cx - 5, h); g.lineTo(cx + 5, h); g.lineTo(cx, h - 8); g.closePath(); g.fill();
    }
    const px = xOf(pos);
    if (px >= 0 && px <= w) {
      g.fillStyle = '#ffffff'; g.fillRect(px, 0, 1.5, h);
      g.beginPath(); g.arc(px, 6, 4, 0, Math.PI * 2); g.fill();
    }
    g.font = 'bold 11px sans-serif';
    const tags = [V.zoom > 1 ? (V.zoom < 10 ? V.zoom.toFixed(1) : Math.round(V.zoom)) + 'x' : '', deck.quant ? 'Q ' + QUANT_LABEL[deck.quant] : ''].filter(Boolean).join('  ');
    if (tags) {   // bottom-right, clear of the zoom buttons in the top corner
      const tw = g.measureText(tags).width;
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(w - tw - 10, h - 18, tw + 8, 15);
      g.fillStyle = '#ff9f1c'; g.fillText(tags, w - tw - 6, h - 6);
    }
  }
  const QUANT_LABEL = { 0.25: '1/4', 0.5: '1/2', 1: 'beat', 4: 'bar' };

  // ---- rotary knobs: drag up/down, wheel, double-click resets ----
  function setupKnobs(root, applyParam) {
    if (!root) return;
    root.querySelectorAll('.knob').forEach(k => {
      const name = k.dataset.p, min = Number(k.dataset.min), max = Number(k.dataset.max), def = Number(k.dataset.def);
      let value = def;
      const needle = k.querySelector('.needle');
      function show() {
        const frac = (value - min) / (max - min);
        needle.style.transform = `rotate(${-135 + frac * 270}deg)`;
      }
      function set(v, notify) {
        value = clamp(v, min, max);
        show();
        if (notify) applyParam(k, name, value);
      }
      show();
      k._set = v => set(v, true);   // lets MIDI / gesture input set a knob directly
      k._get = () => value;
      let drag = null;
      k.addEventListener('pointerdown', e => { drag = { y: e.clientY, v: value }; k.setPointerCapture(e.pointerId); });
      k.addEventListener('pointermove', e => { if (drag) set(drag.v + (drag.y - e.clientY) * (max - min) / 160, true); });
      const end = () => { drag = null; };
      k.addEventListener('pointerup', end);
      k.addEventListener('pointercancel', end);
      k.addEventListener('wheel', e => { e.preventDefault(); set(value + (e.deltaY < 0 ? 1 : -1) * (max - min) / 40, true); }, { passive: false });
      k.addEventListener('dblclick', () => set(def, true));
    });
  }

  // ---- AI stem separation (Demucs, on demand; stems are saved under stems/) ----
  const STEM_NAMES = ['vocals', 'drums', 'bass', 'other'];

  function setStemStatus(deck, text) { deck.root.querySelector('[data-f=stemStatus]').textContent = text; }

  function setupStems(deck) {
    deck.root.querySelector('[data-act=stems]').addEventListener('click', () => stemsButton(deck));
    deck.root.querySelectorAll('[data-stem]').forEach(b => b.addEventListener('click', () => {
      if (!deck.stemGains) return;
      const on = !b.classList.contains('on');
      b.classList.toggle('on', on);
      deck.stemGains[b.dataset.stem].gain.value = on ? 1 : 0;
    }));
  }

  async function stemsButton(deck) {
    if (!deck.track) return;
    if (deck.stemOn) { disableStems(deck); return; }
    const file = deck.track.file;
    const q = '/api/stems?file=' + encodeURIComponent(file);
    try {
      let st = await (await fetch(q, { cache: 'no-store' })).json();
      if (st.status === 'ready') { enableStems(deck, st.stems); return; }
      if (st.status === 'none') {
        const r = await fetch(q, { method: 'POST' });
        if (!r.ok) { setStemStatus(deck, 'Stem separation needs the local server (dashboard_server.py).'); return; }
      }
      setStemStatus(deck, 'Separating stems…');
      pollStems(deck, file);
    } catch (e) {
      setStemStatus(deck, 'Stem separation needs the local server (dashboard_server.py).');
    }
  }

  function pollStems(deck, file) {
    setTimeout(async () => {
      if (!deck.track || deck.track.file !== file) return;   // the deck moved to another track
      try {
        const st = await (await fetch('/api/stems?file=' + encodeURIComponent(file), { cache: 'no-store' })).json();
        if (st.status === 'ready') { enableStems(deck, st.stems); return; }
        if (st.status === 'none') { setStemStatus(deck, 'Separation did not start. Check stems/logs.'); return; }
        setStemStatus(deck, stemProgressText(st));
      } catch (e) { setStemStatus(deck, 'Server not reachable.'); return; }
      pollStems(deck, file);
    }, 2000);
  }

  // e.g. "Separating stems on NVIDIA GeForce RTX 3070 (CUDA)… 45%"
  function stemProgressText(st) {
    if (!st.device || st.device === 'detecting') return 'Separating stems…';
    const pct = st.total ? ' ' + Math.round(100 * (st.done || 0) / st.total) + '%' : '';
    const stage = st.stage === 'saving' ? ' saving…' : st.stage === 'loading' ? ' loading…' : pct;
    const cpuHint = st.deviceKey === 'cpu' ? ' No GPU found, so this takes a few minutes (see documentation/STEMS.md).' : '';
    return 'Separating stems on ' + st.device + '…' + stage + cpuHint;
  }

  function enableStems(deck, urls) {
    if (deck.stemOn) return;
    deck.stemEls = {}; deck.stemGains = {};
    STEM_NAMES.forEach(name => {
      const el = new Audio(urls[name]); el.preload = 'auto';
      const g = ctx.createGain(); g.gain.value = 1;
      ctx.createMediaElementSource(el).connect(g);
      el.preservesPitch = deck.keylock;
      g.connect(deck.trim);
      deck.stemEls[name] = el; deck.stemGains[name] = g;
    });
    // The stems replace the full mix at the gain/EQ input. Mute it, never disconnect it: an unconnected
    // media element stops advancing, and the stems follow its clock (they were rewound ~12 times a second).
    deck.direct.gain.value = 0;
    deck.stemOn = true;
    deck.root.querySelector('[data-act=stems]').classList.add('on');
    deck.root.querySelector('[data-f=stemRow]').hidden = false;
    deck.root.querySelectorAll('[data-stem]').forEach(b => b.classList.add('on'));
    setStemStatus(deck, 'Stems on. Toggle each part.');
  }

  function disableStems(deck) {
    Object.values(deck.stemEls || {}).forEach(el => el.pause());
    Object.values(deck.stemGains || {}).forEach(g => g.disconnect());
    deck.direct.gain.value = 1;
    deck.stemEls = null; deck.stemGains = null; deck.stemOn = false;
    deck.root.querySelector('[data-act=stems]').classList.remove('on');
    deck.root.querySelector('[data-f=stemRow]').hidden = true;
    setStemStatus(deck, '');
  }

  // keep the stem players on the main track's clock, rate and play state
  const STEM_SEEK = 0.25;      // seconds off before a stem is moved by seeking (jumps, cues, loops)
  const STEM_SETTLE = 0.015;   // closer than this needs no correction
  function syncStems(deck) {
    if (!deck.stemOn) return;
    const main = deck.audio, t = main.currentTime;
    Object.values(deck.stemEls).forEach(el => {
      // A seek takes a moment and leaves a playing stem slightly late, so seeking again for a small
      // offset never settles and stutters. Seek only for big gaps; close small ones by speed.
      const off = el.currentTime - t;
      let rate = main.playbackRate;
      if (!el.seeking) {
        if (Math.abs(off) > (main.paused ? STEM_SETTLE : STEM_SEEK)) {
          // still late right after a seek: aim ahead by that much this time
          const lead = !main.paused && performance.now() - (el.soughtAt || 0) < 1000 ? clamp(-off, 0, 1) : 0;
          el.soughtAt = performance.now();
          el.currentTime = t + lead;
        } else if (!main.paused && Math.abs(off) > STEM_SETTLE) {
          rate *= 1 - clamp(off, -0.08, 0.08);
        }
      }
      if (Math.abs(el.playbackRate - rate) > 0.001) el.playbackRate = rate;
      if (main.paused && !el.paused) el.pause();
      if (!main.paused && el.paused) el.play().catch(() => {});
    });
  }

  // ---- waveform zoom and pan (per deck) ----
  function clampView(deck) {
    const V = deck.view, span = 1 / V.zoom;
    V.start = clamp(V.start, 0, 1 - span);
  }
  // the decoded envelope holds detail down to a few milliseconds, so it can zoom much further than the precomputed peaks
  function maxZoom(deck) { return deck.env ? MAX_ZOOM_FINE : MAX_ZOOM_COARSE; }
  function zoomDeck(deck, factor, anchor) {
    const V = deck.view, a = anchor == null ? 0.5 : anchor;
    const pivot = V.start + a / V.zoom;          // keep the point under the cursor fixed
    V.zoom = clamp(V.zoom * factor, 1, maxZoom(deck));
    V.start = pivot - a / V.zoom;
    clampView(deck);
  }
  function fracAt(deck, e) {
    const c = deck.root.querySelector('canvas.wave'), r = c.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1);
  }
  function setupWaveInput(deck) {
    const c = deck.root.querySelector('canvas.wave');
    c.addEventListener('pointerdown', e => {
      deck.panState = { x0: e.clientX, start0: deck.view.start, moved: false };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', e => {
      deck.hoverX = fracAt(deck, e);
      const p = deck.panState;
      if (!p) return;
      const dx = e.clientX - p.x0;
      if (Math.abs(dx) > 4) p.moved = true;
      if (p.moved) {
        const w = c.getBoundingClientRect().width;
        deck.view.start = p.start0 - (dx / w) / deck.view.zoom;   // drag right = move back in the track
        clampView(deck);
      }
    });
    c.addEventListener('pointerup', e => {
      const p = deck.panState;
      deck.panState = null;
      if (p && !p.moved && deck.audio.duration) {               // a plain click seeks
        deck.audio.currentTime = snapTime(deck, (deck.view.start + fracAt(deck, e) / deck.view.zoom) * deck.audio.duration);
      }
    });
    c.addEventListener('pointercancel', () => { deck.panState = null; });
    c.addEventListener('pointerleave', () => { deck.hoverX = null; });
    c.addEventListener('wheel', e => { e.preventDefault(); zoomDeck(deck, e.deltaY < 0 ? 1.25 : 0.8, fracAt(deck, e)); }, { passive: false });
    c.addEventListener('dblclick', () => { deck.view = { start: 0, zoom: 1 }; });
    const bIn = deck.root.querySelector('[data-act=zoomIn]');
    const bOut = deck.root.querySelector('[data-act=zoomOut]');
    const bFit = deck.root.querySelector('[data-act=zoomFit]');
    if (bIn) bIn.addEventListener('click', () => zoomDeck(deck, 1.5));
    if (bOut) bOut.addEventListener('click', () => zoomDeck(deck, 1 / 1.5));
    if (bFit) bFit.addEventListener('click', () => { deck.view = { start: 0, zoom: 1 }; });
    // quantize: snaps click-to-seek, hot cues and loop points to the beat grid
    const qSel = deck.root.querySelector('[data-role=quant]');
    if (qSel) {
      const key = 'djQuant_' + deck.id;
      try { const v = localStorage.getItem(key); if (v != null && qSel.querySelector('option[value="' + v + '"]')) qSel.value = v; } catch (e) {}
      const apply = () => { deck.quant = Number(qSel.value) || 0; qSel.classList.toggle('on', !!deck.quant); };
      qSel.addEventListener('change', () => { apply(); try { localStorage.setItem(key, qSel.value); } catch (e) {} });
      apply();
    }
  }

  // overview bar: click or drag anywhere on the whole track to choose which part the zoomed waveform shows.
  // It only moves the view (centered on the pointer); it does not seek. The view stays put even if the playhead is
  // outside it, until the playhead comes back into view.
  function setupOverviewInput(deck) {
    const c = deck.root.querySelector('canvas.overview');
    if (!c) return;
    const focusAt = e => {
      const r = c.getBoundingClientRect();
      const f = clamp((e.clientX - r.left) / r.width, 0, 1);
      deck.view.start = f - 0.5 / deck.view.zoom;
      clampView(deck);
      deck.viewHold = true;
    };
    c.addEventListener('pointerdown', e => {
      if (!deck.audio.duration) return;
      deck.overviewDrag = true; deck.panState = deck.panState || { x0: e.clientX, start0: deck.view.start, moved: true };
      c.setPointerCapture(e.pointerId); focusAt(e);
    });
    c.addEventListener('pointermove', e => { if (deck.overviewDrag) focusAt(e); });
    const end = () => { if (deck.overviewDrag) { deck.overviewDrag = false; deck.panState = null; } };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  // RMS level of an analyser, mapped from DB_MIN..DB_MAX (the same scale as the faders) to 0..1
  function meterLevel(an) {
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-9);
    return clamp((db - DB_MIN) / (DB_MAX - DB_MIN), 0, 1);
  }
  function paintVu(el, level) {
    if (!el) return;
    // the fill spans the whole meter with the loudness gradient; clipping from the top reveals it up to the level
    el.querySelector('.vu-fill').style.clipPath = 'inset(' + ((1 - level) * 100).toFixed(1) + '% 0 0 0)';
  }

  function fit(c) {
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    c.width = Math.max(1, w * dpr); c.height = Math.max(1, h * dpr);
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    return { g, w, h };
  }

  // ---- AI-free helpers for the mixer ----
  // crossfader: A and C play on the left side, B and D on the right (equal power)
  // crossfader: A and C play on the left side, B and D on the right. Curve is a setting.
  let xfCurve = 'smooth';
  function applyCrossfader(x) {
    xfPos = x;
    let left, right;
    if (xfCurve === 'linear') { left = 1 - x; right = x; }
    else if (xfCurve === 'cut') { left = x < 0.95 ? 1 : (1 - x) / 0.05; right = x > 0.05 ? 1 : x / 0.05; }
    else { left = Math.cos(x * Math.PI / 2); right = Math.sin(x * Math.PI / 2); }
    xfade.a.gain.value = left; xfade.c.gain.value = left;
    xfade.b.gain.value = right; xfade.d.gain.value = right;
  }

  const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  function fillTrackPickers(root) {
    (root || document).querySelectorAll('select.trackpick').forEach(sel => {
      const keep = sel.value;
      sel.innerHTML = '<option value="">Nothing loaded</option>' + [...lib.values()].map(t =>
        `<option value="${escAttr(t.file)}">${escAttr((t.artist || '') + ' – ' + (t.track || ''))}</option>`).join('');
      sel.value = keep;
    });
  }

  // ---- control registry: every deck and mixer control under a stable id, for MIDI, gestures and code ----
  // Each control calls the same functions as the on-screen control and moves the on-screen control with it.
  function registerControls(root, C) {
    const fader = role => root.querySelector(`[data-role=${role}]`);
    const setFader = (role, v) => { const inp = fader(role); if (inp) { inp.value = v; inp.dispatchEvent(new Event('input')); } };
    const knob = (fx, p) => root.querySelector(fx ? `.mix-grid .knob[data-fx="${fx}"][data-p="${p}"]` : `.mix-grid .knob[data-p="${p}"]:not([data-fx])`);
    const knobRange = (id, label, group, el, fallback) => C.define({
      id, label, group, kind: 'range', min: el ? Number(el.dataset.min) : fallback.min, max: el ? Number(el.dataset.max) : fallback.max,
      def: el ? Number(el.dataset.def) : fallback.def,
      get: () => (el && el._get ? el._get() : fallback.get()),
      set: v => (el && el._set ? el._set(v) : fallback.set(v)),
    });

    DECK_IDS.forEach(id => {
      const deck = decks[id], r = deck.root, U = id.toUpperCase(), g = 'Deck ' + U, P = 'deck.' + id + '.';
      const btn = (key, label, press, release) => C.define({ id: P + key, label: g + ' · ' + label, group: g, kind: 'button', press, release });
      const tog = (key, label, get, set) => C.define({ id: P + key, label: g + ' · ' + label, group: g, kind: 'toggle', get, set });

      C.define({ id: P + 'play', label: g + ' · Play / pause', group: g, kind: 'button', press: () => togglePlay(deck), get: () => !deck.audio.paused });
      btn('cuePoint', 'Cue (CDJ style)', () => cueDown(deck), () => cueUp(deck));
      tog('pfl', 'Headphone cue (PFL)', () => deck.cueOn, v => {
        if (v !== deck.cueOn) toggleMonitorCue(deck);
        const b = r.querySelector('[data-act=cue]'); if (b) b.classList.toggle('on', deck.cueOn);
      });
      btn('autofill', 'Autofill best next track', () => autofill(deck));
      btn('randomfill', 'Load a random track', () => randomFill(deck));
      tog('autoSync', 'Auto beat match', () => !!deck.auto, v => setAutoSync(deck, v));
      btn('sync', 'Sync tempo', () => { const b = r.querySelector('[data-act=sync]'); if (b) b.click(); });
      tog('keylock', 'Key lock', () => deck.keylock, v => setKeylock(deck, v));
      C.define({ id: P + 'tempo', label: g + ' · Tempo fader', group: g, kind: 'range', min: -1, max: 1, def: 0,
                 get: () => (deck.audio.playbackRate - 1) / deck.tempoRange, set: v => setRate(deck, 1 + v * deck.tempoRange) });
      btn('tempoRange', 'Tempo range (cycle)', () => cycleTempoRange(deck));
      C.define({ id: P + 'jog', label: g + ' · Jog wheel', group: g, kind: 'encoder', turn: d => jogTurn(deck, d) });
      btn('bend.up', 'Pitch bend up (hold)', () => bendStart(deck, 1.04), () => bendEnd(deck));
      btn('bend.down', 'Pitch bend down (hold)', () => bendStart(deck, 0.96), () => bendEnd(deck));
      btn('nudge.back', 'Nudge back', () => nudge(deck, -0.03));
      btn('nudge.fwd', 'Nudge forward', () => nudge(deck, 0.03));
      [1, 2, 3, 4].forEach(n => {
        btn('hotcue.' + n, 'Hot cue ' + n, () => padClick(deck, n));
        btn('hotcue.' + n + '.clear', 'Clear hot cue ' + n, () => { if (deck.track) { saveCue(deck.track.file, n, null); refreshPads(deck); } });
      });
      btn('loop.in', 'Loop in', () => loopIn(deck));
      btn('loop.out', 'Loop out', () => loopOut(deck));
      btn('loop.toggle', 'Loop on / off', () => loopToggle(deck));
      btn('loop.clear', 'Loop clear', () => loopClear(deck));
      btn('loop.halve', 'Loop halve', () => loopResize(deck, 0.5));
      btn('loop.double', 'Loop double', () => loopResize(deck, 2));
      [1, 2, 4, 8, 16].forEach(n => btn('loop.beat.' + n, n + '-beat loop', () => loopBeats(deck, n)));
      btn('beatjump.back', 'Beat jump back', () => beatJump(deck, -BEATJUMP_BEATS));
      btn('beatjump.fwd', 'Beat jump forward', () => beatJump(deck, BEATJUMP_BEATS));

      knobRange(P + 'trim', g + ' · Gain (trim)', g, knob(id, 'gain'), { min: -12, max: 12, def: 0, get: () => 0, set: v => deck.set('gain', Math.pow(10, v / 20)) });
      ['high', 'mid', 'low'].forEach(band => {
        const el = knob(id, band), name = band[0].toUpperCase() + band.slice(1);
        knobRange(P + 'eq.' + band, g + ' · EQ ' + name, g, el, { min: -12, max: 12, def: 0, get: () => deck.eq[band], set: v => deck.set(band, v) });
        tog('eq.' + band + '.kill', 'EQ ' + name + ' kill', () => deck.kill[band], v => { deck.setKill(band, v); if (el) el.classList.toggle('killed', !!v); });
      });
      knobRange(P + 'filter', g + ' · Filter (LP ← → HP)', g, knob(id, 'filter'), { min: -1, max: 1, def: 0, get: () => deck.filterVal, set: v => deck.setFilter(v) });
      knobRange(P + 'fx.amount', g + ' · FX amount', g, knob(id, 'fx'), { min: 0, max: 1, def: 0, get: () => deck.fxAmount, set: v => deck.setFx(v) });
      btn('fx.next', 'FX type (next)', () => {
        const b = root.querySelector(`.fxcycle[data-fx="${id}"]`);
        if (b) b.click(); else deck.setFxType(FX_TYPES[(FX_TYPES.indexOf(deck.fxType) + 1) % FX_TYPES.length]);
      });
      C.define({ id: P + 'vol', label: g + ' · Channel fader (dB)', group: g, kind: 'range', min: DB_MIN, max: DB_MAX, def: 0,
                 get: () => Number(fader('vol' + U).value), set: v => setFader('vol' + U, v) });
      btn('stems', 'Stems on / off', () => { const b = r.querySelector('[data-act=stems]'); if (b) b.click(); });
      STEM_NAMES.forEach(name => tog('stem.' + name, 'Stem ' + name, () => !!(deck.stemGains && deck.stemGains[name].gain.value > 0), v => {
        if (!deck.stemGains) return;
        deck.stemGains[name].gain.value = v ? 1 : 0;
        const b = r.querySelector(`[data-stem=${name}]`); if (b) b.classList.toggle('on', !!v);
      }));
    });

    const M = 'Mixer';
    C.define({ id: 'mixer.crossfader', label: 'Crossfader', group: M, kind: 'range', min: 0, max: 1, def: 0.5, get: () => xfPos, set: v => setFader('xfader', v) });
    C.define({ id: 'mixer.master', label: 'Master volume (dB)', group: M, kind: 'range', min: DB_MIN, max: DB_MAX, def: 0, get: () => Number(fader('master').value), set: v => setFader('master', v) });
    knobRange('mixer.monitor', 'Headphone volume', M, knob(null, 'monitor'), { min: 0, max: 1, def: 0.7, get: () => monitorGain.gain.value, set: v => { monitorGain.gain.value = v; } });
    knobRange('mixer.cueMix', 'Headphone cue / master mix', M, knob(null, 'cueMix'), { min: 0, max: 1, def: 0, get: () => 0, set: setCueMix });
    C.define({ id: 'mixer.shift', label: 'Shift (modifier for mappings)', group: M, kind: 'button' });
  }

  function routeLimiter() {
    try { master.disconnect(); } catch (e) {}
    master.connect(limiterOn ? limiter : postMaster);
  }
  function setCueMix(v) {
    cueBus.gain.setTargetAtTime(Math.cos(v * Math.PI / 2), ctx.currentTime, 0.01);
    masterToMonitor.gain.setTargetAtTime(Math.sin(v * Math.PI / 2), ctx.currentTime, 0.01);
  }

  // ---- deck state: saved to localStorage so a refresh puts the decks back (see deck_state.js for what is and is not kept) ----
  // the channel strip knobs live in the mixer, tagged with their deck, not inside the deck panel
  const knobOf = (root, id, p) => root.querySelector('.knob[data-fx=' + id + '][data-p=' + p + ']');
  function snapshotDesk(root) {
    const val = sel => { const el = root.querySelector(sel); return el ? Number(el.value) : null; };
    const out = { decks: {}, xfader: val('[data-role=xfader]'), master: val('[data-role=master]') };
    DECK_IDS.forEach(id => {
      const d = decks[id], U = id.toUpperCase();
      const gainKnob = knobOf(root, id, 'gain');
      out.decks[id] = {
        file: d.track ? d.track.file : null,
        pos: d.pendingPos != null ? d.pendingPos : (d.audio.currentTime || 0),
        rate: val('[data-role=rate' + U + ']'), tempoRange: d.tempoRange, keylock: d.keylock,
        gain: gainKnob && gainKnob._get ? gainKnob._get() : 0,
        eq: Object.assign({}, d.eq), kill: Object.assign({}, d.kill), filter: d.filterVal,
        fx: d.fxAmount, fxType: d.fxType, vol: val('[data-role=vol' + U + ']'),
        loop: { inT: d.loop.inT, outT: d.loop.outT, on: d.loop.on },
      };
    });
    return out;
  }
  function restoreDesk(root, saved) {
    const setInput = (sel, v) => {
      const el = root.querySelector(sel);
      if (el && v != null) { el.value = v; el.dispatchEvent(new Event('input')); }
    };
    setInput('[data-role=xfader]', saved.xfader);
    setInput('[data-role=master]', saved.master);
    DECK_IDS.forEach(id => {
      const s = saved.decks[id], deck = decks[id];
      if (!s) return;
      const U = id.toUpperCase();
      const t = s.file && lib.get(s.file);   // a track that left the library just leaves the deck empty
      if (t) {
        load(lib, deck, s.file);
        if (s.pos > 0) {
          deck.pendingPos = s.pos;
          const seek = () => { if (deck.track === t && deck.pendingPos != null) deck.audio.currentTime = Math.min(deck.pendingPos, deck.audio.duration || deck.pendingPos); deck.pendingPos = null; };
          deck.audio.addEventListener('loadedmetadata', seek, { once: true });
        }
        deck.loop = { inT: s.loop.inT, outT: s.loop.outT, on: s.loop.on };
        refreshLoop(deck);
      }
      setTempoRange(deck, s.tempoRange);
      setRate(deck, s.rate);
      setKeylock(deck, s.keylock);
      setInput('[data-role=vol' + U + ']', s.vol);
      const knob = p => knobOf(root, id, p);
      [['gain', s.gain], ['low', s.eq.low], ['mid', s.eq.mid], ['high', s.eq.high], ['fx', s.fx]].forEach(([p, v]) => { const k = knob(p); if (k && k._set) k._set(v); });
      BANDS.forEach(b => { deck.setKill(b, s.kill[b]); const k = knob(b); if (k) k.classList.toggle('killed', s.kill[b]); });
      deck.setFilter(s.filter);
      if (s.fxType && FX_TYPES.includes(s.fxType)) { deck.setFxType(s.fxType); const b = root.querySelector('.fxcycle[data-fx=' + id + ']'); if (b) b.textContent = s.fxType; }
    });
  }
  // save on any change in the desk (debounced), on a slow timer for the playhead, and when the page goes away
  function startDeckStateSaving(root, store) {
    const save = () => { try { store.save(snapshotDesk(root)); } catch (e) {} };
    let timer = null;
    const later = () => { clearTimeout(timer); timer = setTimeout(save, 400); };
    ['input', 'change', 'click', 'pointerup', 'wheel', 'dblclick', 'drop'].forEach(ev => root.addEventListener(ev, later, { passive: true }));
    setInterval(save, 3000);
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
  }

  function initDjDesk(container) {
    if (!container || booted) return;
    const root = container.querySelector('#djRoot') || container;
    booted = true;
    const tracks = (window.MUSIC_DATA && window.MUSIC_DATA.tracks) || [];
    const byFile = new Map(tracks.map(t => [t.file, t]));
    lib = byFile;
    const AC = window.AudioContext || window.webkitAudioContext;
    // the output buffer size follows the playback mode (Settings > Playback); an older browser may not know the hint
    try { ctx = new AC({ latencyHint: PP ? PP.settings(playbackMode).latencyHint : 'interactive' }); } catch (e) { ctx = new AC(); }
    master = ctx.createGain();
    analyser = ctx.createAnalyser(); analyser.fftSize = 2048;
    xfade = { a: ctx.createGain(), b: ctx.createGain(), c: ctx.createGain(), d: ctx.createGain() };
    monitorGain = ctx.createGain(); monitorGain.gain.value = 0.7;
    cueBus = ctx.createGain(); cueBus.gain.value = 1;              // PFL channels into the headphones
    masterToMonitor = ctx.createGain(); masterToMonitor.gain.value = 0;   // cue mix: how much master is blended in
    cueBus.connect(monitorGain); masterToMonitor.connect(monitorGain);
    // limiter on the master so boosted channels (faders and gain go above 0 dB) do not clip the output
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.12;
    postMaster = ctx.createGain();
    monitorDestination = ctx.createMediaStreamDestination();
    monitorGain.connect(monitorDestination);
    monitorElement = document.createElement('audio');
    monitorElement.autoplay = true;
    monitorElement.srcObject = monitorDestination.stream;
    monitorElement.style.display = 'none';
    root.appendChild(monitorElement);
    DECK_IDS.forEach(id => xfade[id].connect(master));
    try { limiterOn = localStorage.getItem('djLimiter') !== 'off'; } catch (e) {}
    limiter.connect(postMaster);
    routeLimiter();
    postMaster.connect(analyser); analyser.connect(ctx.destination);
    postMaster.connect(masterToMonitor);

    // all four decks exist; the deck-count dropdown decides how many are shown
    decks = {};
    DECK_IDS.forEach(id => { decks[id] = makeDeck(id, root.querySelector('#deck' + id.toUpperCase())); });
    const countSel = root.querySelector('[data-role=deckCount]');
    if (countSel) countSel.addEventListener('change', () => {
      root.classList.toggle('four', countSel.value === '4');
      try { localStorage.setItem('djDeckCount', countSel.value); } catch (e) {}
    });
    const savedDeckCount = (() => { try { return localStorage.getItem('djDeckCount'); } catch (e) { return null; } })();
    if (countSel && (savedDeckCount === '2' || savedDeckCount === '4')) countSel.value = savedDeckCount;
    if (countSel) root.classList.toggle('four', countSel.value === '4');

    // drop a library track onto a deck panel to load it
    DECK_IDS.forEach(id => {
      const panel = decks[id].root;
      panel.addEventListener('dragover', e => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('text/plain')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          panel.classList.add('drop-hot');
        }
      });
      panel.addEventListener('dragleave', () => panel.classList.remove('drop-hot'));
      panel.addEventListener('drop', e => {
        e.preventDefault();
        panel.classList.remove('drop-hot');
        const file = e.dataTransfer.getData('text/plain');
        if (file && lib.get(file)) load(lib, decks[id], file);
      });
    });

    fillTrackPickers(root);
    root.querySelectorAll('select.trackpick').forEach(sel => {
      sel.addEventListener('change', () => { if (sel.value) load(lib, decks[sel.dataset.deck], sel.value); });
    });

    // collapse / expand the whole desk, if the header button is present
    const collapseBtn = root.querySelector('[data-act=collapse]');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        const collapsed = root.classList.toggle('collapsed');
        collapseBtn.textContent = collapsed ? 'Expand ▼' : 'Collapse ▲';
      });
    }

    // per-deck controls
    DECK_IDS.forEach(id => {
      const deck = decks[id], r = deck.root;
      r.querySelector('[data-act=play]').addEventListener('click', () => togglePlay(deck));
      setupJog(deck);
      const cueBtn = r.querySelector('[data-act=cue]');
      if (cueBtn) cueBtn.addEventListener('click', () => {
        toggleMonitorCue(deck);
        cueBtn.classList.toggle('on', deck.cueOn);
      });
      setupStems(deck);
      r.querySelector('[data-act=sync]').addEventListener('click', () => {
        const src = syncSource(id);
        if (!src || !deck.track || !deck.track.bpm || !src.track || !src.track.bpm) return;
        setRate(deck, src.track.bpm * src.audio.playbackRate / deck.track.bpm);
      });
      const fillBtn = r.querySelector('[data-act=autofill]');
      if (fillBtn) fillBtn.addEventListener('click', () => autofill(deck));
      const randBtn = r.querySelector('[data-act=randomfill]');
      if (randBtn) randBtn.addEventListener('click', () => randomFill(deck));
      const autoBtn = r.querySelector('[data-act=autoSync]');
      if (autoBtn) autoBtn.addEventListener('click', () => setAutoSync(deck, !deck.auto));
      deck.audio.addEventListener('play', () => { deck.autoJump = false; });
      deck.audio.addEventListener('seeked', () => { if (deck.audio.paused) deck.autoJump = false; });
      const masterBtn = r.querySelector('[data-act=master]');
      if (masterBtn) masterBtn.addEventListener('click', () => { syncMaster = syncMaster === id ? null : id; refreshMasterUi(); });
      r.querySelectorAll('[data-act=bpm]').forEach(b => b.addEventListener('click', () => bpmAdjust(deck, Number(b.dataset.d))));
      r.querySelectorAll('[data-act=nudge]').forEach(b => b.addEventListener('click', () => nudge(deck, Number(b.dataset.d))));
      // hold to speed up (a quick pitch-preserving push), release to return
      const hold = r.querySelector('[data-act=hold]');
      hold.addEventListener('pointerdown', () => bendStart(deck, 1.06));
      const release = () => bendEnd(deck);
      hold.addEventListener('pointerup', release); hold.addEventListener('pointerleave', release);

      const cuePtBtn = r.querySelector('[data-act=cuePoint]');
      if (cuePtBtn) {
        cuePtBtn.addEventListener('pointerdown', e => { cuePtBtn.setPointerCapture(e.pointerId); cueDown(deck); });
        cuePtBtn.addEventListener('pointerup', () => cueUp(deck));
        cuePtBtn.addEventListener('pointercancel', () => cueUp(deck));
      }
      const keyBtn = r.querySelector('[data-act=keylock]');
      if (keyBtn) keyBtn.addEventListener('click', () => setKeylock(deck, !deck.keylock));
      setKeylock(deck, true);
      const rangeBtn = r.querySelector('[data-act=tempoRange]');
      if (rangeBtn) rangeBtn.addEventListener('click', () => cycleTempoRange(deck));
      r.querySelectorAll('[data-act=loopHalve]').forEach(b => b.addEventListener('click', () => loopResize(deck, 0.5)));
      r.querySelectorAll('[data-act=loopDouble]').forEach(b => b.addEventListener('click', () => loopResize(deck, 2)));
      r.querySelectorAll('[data-act=beatJump]').forEach(b => b.addEventListener('click', () => beatJump(deck, Number(b.dataset.beats))));

      r.querySelector('[data-act=loopIn]').addEventListener('click', () => loopIn(deck));
      r.querySelector('[data-act=loopOut]').addEventListener('click', () => loopOut(deck));
      r.querySelectorAll('[data-act=loopBeat]').forEach(b => b.addEventListener('click', () => loopBeats(deck, Number(b.dataset.beats))));
      r.querySelector('[data-act=loopToggle]').addEventListener('click', () => loopToggle(deck));
      r.querySelector('[data-act=loopClear]').addEventListener('click', () => loopClear(deck));

      r.querySelector('input[data-p=rate]').addEventListener('input', e => setRate(deck, Number(e.target.value)));
      deck.audio.addEventListener('loadedmetadata', () => drawWave(deck));
      setupWaveInput(deck);
      setupOverviewInput(deck);
    });

    // square-handle faders (tempo, channel and master): drag anywhere on the track, double-click resets
    root.querySelectorAll('.sqfader').forEach(sf => {
      const inp = root.querySelector(`[data-role=${sf.dataset.for}]`);
      if (!inp) return;
      const h = sf.querySelector('.sqh');
      // read the range live: the tempo fader's range changes with the ±8/16/50% button
      let min, max;
      const range = () => { min = Number(inp.min) || 0; max = Number(inp.max) || 1; };
      range();
      const horizontal = sf.classList.contains('hfader');   // the crossfader moves left to right
      if (horizontal && sf.dataset.for === 'xfader') {   // crossfader markers: ticks every quarter, the centre one is highlighted
        [0, 0.25, 0.5, 0.75, 1].forEach(f => {
          ['top', 'bottom'].forEach(side => {
            const t = document.createElement('div');
            t.className = 'xf-mark ' + side + (f === 0.5 ? ' center' : '');
            t.style.left = (f * 100) + '%';
            sf.appendChild(t);
          });
        });
      }
      const place = () => {
        range();
        const frac = (Number(inp.value) - min) / (max - min);
        if (horizontal) h.style.left = `calc(${(frac * 100).toFixed(2)}% - 7px)`;
        else h.style.bottom = `calc(${(frac * 100).toFixed(2)}% - 7px)`;
      };
      const setFromPointer = e => {
        range();
        const r = sf.getBoundingClientRect();
        const frac = horizontal
          ? clamp((e.clientX - r.left) / r.width, 0, 1)
          : clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
        inp.value = min + frac * (max - min);
        inp.dispatchEvent(new Event('input'));
      };
      let dragging = false;
      sf.addEventListener('pointerdown', e => { dragging = true; sf.setPointerCapture(e.pointerId); setFromPointer(e); });
      sf.addEventListener('pointermove', e => { if (dragging) setFromPointer(e); });
      const stop = () => { dragging = false; };
      sf.addEventListener('pointerup', stop);
      sf.addEventListener('pointercancel', stop);
      sf.addEventListener('dblclick', () => { inp.value = inp.defaultValue; inp.dispatchEvent(new Event('input')); });
      if (min < 0 && max > 0 && !horizontal && !sf.classList.contains('tempo')) {   // mark 0 dB on the volume faders
        const z = document.createElement('div');
        z.className = 'sq-zero';
        z.style.bottom = ((-min / (max - min)) * 100).toFixed(2) + '%';
        sf.appendChild(z);
      }
      inp.addEventListener('input', place);
      inp._place = place;
      place();
    });

    // VU meters use the same loudness gradient as the waveforms
    root.style.setProperty('--level-gradient', vuGradient());

    // dB graduations along every VU meter: the same scale as the faders beside them
    root.querySelectorAll('.vu').forEach(vu => {
      [12, 6, 0, -6, -12, -24, -36].forEach(db => {
        const tick = document.createElement('div');
        tick.className = 'vu-tick' + (db === 0 ? ' zero' : '');
        tick.style.bottom = (((db - DB_MIN) / (DB_MAX - DB_MIN)) * 100).toFixed(2) + '%';
        tick.innerHTML = '<span>' + (db > 0 ? '+' + db : db) + '</span>';
        vu.appendChild(tick);
      });
    });

    // channel strips: EQ knobs (high/mid/low) and the effect amount, each knob tagged with its channel
    setupKnobs(root.querySelector('.mix-grid'), (knob, name, v) => {
      if (name === 'monitor' || name === 'cueMix') {
        if (name === 'monitor') monitorGain.gain.value = v; else setCueMix(v);
        const kv = knob.querySelector('.kv');
        if (kv) kv.textContent = FMT[name === 'monitor' ? 'vol' : 'cueMix'](v);
        return;
      }
      const deck = decks[knob.dataset.fx];
      if (!deck) return;
      if (name === 'fx') deck.setFx(v);
      else if (name === 'gain') deck.set('gain', Math.pow(10, v / 20));
      else deck.set(name, v);
      const kv = knob.querySelector('.kv');
      if (kv) kv.textContent = FMT[name] ? FMT[name](v) : Math.round(v * 100) + '%';
    });
    // right-click an EQ knob to kill (or bring back) that band
    root.querySelectorAll('.mix-grid .knob[data-fx]').forEach(k => {
      if (!['low', 'mid', 'high'].includes(k.dataset.p)) return;
      k.title = 'Drag or scroll to turn · double-click resets · right-click kills the band';
      k.addEventListener('contextmenu', e => {
        e.preventDefault();
        const deck = decks[k.dataset.fx];
        if (deck) { deck.setKill(k.dataset.p, !deck.kill[k.dataset.p]); k.classList.toggle('killed', deck.kill[k.dataset.p]); }
      });
    });
    root.querySelectorAll('.fxcycle').forEach(btn => {
      const deck = decks[btn.dataset.fx];
      if (!deck) return;
      btn.addEventListener('click', ev => {
        const step = ev.shiftKey ? FX_TYPES.length - 1 : 1;
        const t = FX_TYPES[(FX_TYPES.indexOf(deck.fxType) + step) % FX_TYPES.length];
        deck.setFxType(t);
        btn.textContent = t;
      });
    });

    // channel volume faders (A, B, C, D) and master
    ['a', 'b', 'c', 'd'].forEach(id => {
      const inp = root.querySelector(`[data-role=vol${id.toUpperCase()}]`);
      const readout = root.querySelector(`[data-f=vol${id.toUpperCase()}]`);
      if (!inp) return;
      inp.addEventListener('input', () => {
        const db = Number(inp.value);
        decks[id].set('vol', dbToGain(db));
        if (readout) readout.textContent = FMT.fader(db);
      });
      decks[id].set('vol', dbToGain(Number(inp.value)));
    });
    const masterFader = root.querySelector('[data-role=master]');
    masterFader.addEventListener('input', () => {
      const db = Number(masterFader.value);
      master.gain.value = dbToGain(db);
      root.querySelector('[data-f=master]').textContent = FMT.fader(db);
    });
    master.gain.value = dbToGain(Number(masterFader.value));

    const monFader = root.querySelector('[data-role=monitor]');
    if (monFader) {
      const monRead = root.querySelector('[data-f=monitor]');
      monFader.addEventListener('input', () => {
        const v = Number(monFader.value);
        monitorGain.gain.value = v;
        if (monRead) monRead.textContent = Math.round(v * 100) + '%';
      });
      monitorGain.gain.value = Number(monFader.value);
    }

    const xf = root.querySelector('[data-role=xfader]');
    xf.addEventListener('input', () => applyCrossfader(Number(xf.value)));
    applyCrossfader(Number(xf.value));
    const audioBtn = root.querySelector('[data-role=audioOn]');
    const audioState = root.querySelector('[data-role=audioState]');
    const showAudio = () => {
      const on = ctx.state === 'running';
      if (audioState) { audioState.textContent = on ? 'Audio is running' : 'Audio is paused. Click Enable audio.'; audioState.classList.toggle('ok', on); }
      if (audioBtn) audioBtn.disabled = on;
    };
    if (audioBtn) audioBtn.addEventListener('click', () => { ctx.resume().then(showAudio); });
    ctx.addEventListener('statechange', showAudio);
    showAudio();
    const xfSel = root.querySelector('[data-role=xfCurve]');
    if (xfSel) {
      try { xfCurve = localStorage.getItem('djXfCurve') || 'smooth'; } catch (e) {}
      xfSel.value = xfCurve;
      xfSel.addEventListener('change', () => {
        xfCurve = xfSel.value;
        try { localStorage.setItem('djXfCurve', xfCurve); } catch (e) {}
        applyCrossfader(Number(xf.value));
      });
      applyCrossfader(Number(xf.value));
    }
    const limiterBox = root.querySelector('[data-role=limiter]');
    if (limiterBox) {
      limiterBox.checked = limiterOn;
      limiterBox.addEventListener('change', () => {
        limiterOn = limiterBox.checked; routeLimiter();
        try { localStorage.setItem('djLimiter', limiterOn ? 'on' : 'off'); } catch (e) {}
      });
    }
    const showDb = root.querySelector('[data-role=showDb]');
    if (showDb) {
      try { showDb.checked = localStorage.getItem('djShowDb') === '1'; } catch (err) {}
      const applyDb = () => root.classList.toggle('show-db', showDb.checked);
      applyDb();
      showDb.addEventListener('change', () => {
        applyDb();
        try { localStorage.setItem('djShowDb', showDb.checked ? '1' : '0'); } catch (err) {}
      });
    }
    const modeSel = root.querySelector('[data-role=playbackMode]');
    if (modeSel && PP) {
      modeSel.value = playbackMode;
      const hint = root.querySelector('[data-role=playbackHint]');
      const say = () => { if (hint) hint.textContent = modeSel.value === playbackModeAtStart ? '' : 'Reload the page (or restart the app) to apply this.'; };
      modeSel.addEventListener('change', () => { PP.save(localStorage, modeSel.value); say(); });
    }
    const resetBtn = root.querySelector('[data-role=resetSettings]');
    if (resetBtn) resetBtn.addEventListener('click', () => {
      ['djDeckCount', 'djBeatDensity', 'djMonitorDevice', 'djMainsDevice', 'djMicDevice', 'djMicOn', 'djMicLevel', 'djXfCurve', 'djShowDb', 'djLimiter', 'djPlaybackMode'].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
      const micBox = root.querySelector('[data-role=micOn]');
      if (micBox) { micBox.checked = false; micBox.dispatchEvent(new Event('change')); }
      [['[data-role=deckCount]', '2'], ['[data-role=playbackMode]', 'balanced'], ['[data-role=beatDensity]', 'auto'], ['[data-role=monitorOutput]', ''], ['[data-role=mainsOutput]', ''], ['[data-role=micInput]', ''], ['[data-role=micLevel]', '0.8'], ['[data-role=xfCurve]', 'smooth']].forEach(([sel, v]) => {
        const el = root.querySelector(sel);
        if (el) { el.value = v; el.dispatchEvent(new Event('change')); }
      });
      if (showDb) { showDb.checked = false; showDb.dispatchEvent(new Event('change')); }
      if (limiterBox) { limiterBox.checked = true; limiterBox.dispatchEvent(new Event('change')); }
      const stems = root.querySelector('[data-role=stemDevice]');
      if (stems && !stems.disabled) { stems.value = 'auto'; stems.dispatchEvent(new Event('change')); }
    });
    const settingsModal = root.querySelector('[data-role=settingsModal]');
    const resetShowBtn = root.querySelector('[data-role=resetShow]'), resetShowHint = root.querySelector('[data-role=resetShowHint]');
    const showResetHint = () => { if (resetShowHint && usedTracks) resetShowHint.textContent = usedTracks.size() + ' track' + (usedTracks.size() === 1 ? '' : 's') + ' used so far this show. Auto and Random skip them.'; };
    if (resetShowBtn) resetShowBtn.addEventListener('click', () => {
      if (!usedTracks) return;
      usedTracks.reset();
      // tracks still on a deck count as used again, so they are not picked for another deck
      DECK_IDS.forEach(x => { const d = decks[x]; if (d && d.track) usedTracks.add(d.track.file); });
      showResetHint();
      if (resetShowHint) resetShowHint.textContent = 'Show reset. Auto and Random can use any track again (except those loaded on a deck now).';
    });
    root.querySelector('[data-role=openSettings]').addEventListener('click', () => {
      showResetHint();
      if (settingsModal && typeof settingsModal.showModal === 'function') settingsModal.showModal();
    });
    // Show recording: the mains mix after the limiter (so the mic is in it), saved by the local server as it is recorded.
    (function setupRecording() {
      const SR = window.ShowRecorder;
      const btns = ['recToggle', 'recToggle2'].map(r => root.querySelector('[data-role=' + r + ']')).filter(Boolean);
      const fab = root.querySelector('[data-role=recToggle]'), fabLabel = root.querySelector('[data-role=recLabel]');
      const stateEl = root.querySelector('[data-role=recState]'), hintEl = root.querySelector('[data-role=recHint]');
      const dirInput = root.querySelector('[data-role=recDir]');
      if (!SR || !btns.length) return;
      const post = async (url, body) => {
        const r = await fetch(url, { method: 'POST', body, cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      };
      let tap = null, timer = null;
      const recorder = SR.createRecorder({
        MediaRecorder: window.MediaRecorder,
        getStream() {
          if (ctx.state === 'suspended') ctx.resume();
          tap = ctx.createMediaStreamDestination();
          postMaster.connect(tap);
          return tap.stream;
        },
        releaseStream() { if (tap) { try { postMaster.disconnect(tap); } catch (e) {} tap = null; } },
        api: {
          start: name => post('/api/record/start?name=' + encodeURIComponent(name)),
          chunk: (id, blob) => post('/api/record/chunk?id=' + encodeURIComponent(id), blob),
          stop: id => post('/api/record/stop?id=' + encodeURIComponent(id))
        },
        onChange: render
      });
      function render() {
        const s = recorder.state(), on = s.status === 'recording', busy = s.status === 'starting' || s.status === 'stopping';
        const t = SR.formatElapsed(recorder.elapsed());
        if (fab) { fab.classList.toggle('is-recording', on); fab.setAttribute('aria-pressed', on ? 'true' : 'false'); }
        if (fabLabel) fabLabel.textContent = on ? 'REC ' + t : (s.status === 'stopping' ? 'Saving…' : 'REC');
        btns.forEach(b => { b.disabled = busy; b.title = on ? 'Stop recording and save the file' : 'Record the mains mix to a file'; });
        const b2 = root.querySelector('[data-role=recToggle2]'); if (b2) b2.textContent = on ? 'Stop recording' : 'Start recording';
        if (stateEl) {
          stateEl.classList.toggle('rec', on);
          stateEl.textContent = s.error ? s.error : on ? 'Recording ' + t + ' to ' + s.name : s.status === 'starting' ? 'Starting…' : s.status === 'stopping' ? 'Saving…' : (s.path ? 'Saved ' + s.path : 'Not recording.');
        }
        if (on && !timer) timer = setInterval(render, 500);
        if (!on && timer) { clearInterval(timer); timer = null; }
      }
      btns.forEach(b => b.addEventListener('click', () => { if (recorder.state().status === 'recording') recorder.stop(); else recorder.start(); }));
      window.addEventListener('beforeunload', e => { if (recorder.state().status === 'recording') { e.preventDefault(); e.returnValue = ''; } });
      async function loadDir() {
        try {
          const j = await (await fetch('/api/record-settings', { cache: 'no-store' })).json();
          if (dirInput) { dirInput.value = j.dir === j.default ? '' : j.dir; dirInput.placeholder = j.default; }
          if (hintEl) hintEl.textContent = 'Saving to ' + j.dir;
        } catch (e) { if (hintEl) hintEl.textContent = 'The server is not reachable, so recording is unavailable.'; }
      }
      if (dirInput) dirInput.addEventListener('change', async () => {
        try {
          const j = await post('/api/record-settings?dir=' + encodeURIComponent(dirInput.value.trim()));
          if (hintEl) hintEl.textContent = 'Saving to ' + j.dir;
        } catch (e) { if (hintEl) hintEl.textContent = e.message; }
      });
      loadDir(); render();
    })();
    // Stem device is stored by the local server, so every page that starts a separation uses it.
    const stemDevice = root.querySelector('[data-role=stemDevice]');
    if (stemDevice) {
      const hint = root.querySelector('[data-role=stemDeviceHint]');
      const sync = async (value) => {
        try {
          const r = await fetch('/api/stem-settings' + (value ? '?device=' + value : ''), { method: value ? 'POST' : 'GET', cache: 'no-store' });
          if (!r.ok) throw new Error(r.status);
          stemDevice.value = (await r.json()).device;
          stemDevice.disabled = false;
          hint.textContent = 'Applies to the next separation.';
        } catch (e) {
          stemDevice.disabled = true;
          hint.textContent = 'Needs the local server (dashboard_server.py).';
        }
      };
      stemDevice.addEventListener('change', () => sync(stemDevice.value));
      root.querySelector('[data-role=openSettings]').addEventListener('click', () => sync());
    }
    const monitorOutput = root.querySelector('[data-role=monitorOutput]');
    const beatDensitySelect = root.querySelector('[data-role=beatDensity]');
    if (beatDensitySelect) {
      try { beatDensity = localStorage.getItem('djBeatDensity') || 'auto'; } catch (e) {}
      beatDensitySelect.value = beatDensity;
      beatDensitySelect.addEventListener('change', () => {
        beatDensity = beatDensitySelect.value;
        try { localStorage.setItem('djBeatDensity', beatDensity); } catch (e) {}
      });
    }
    const monitorRefresh = root.querySelector('[data-role=monitorRefresh]');
    const monitorHint = root.querySelector('[data-role=monitorHint]');
    const mainsOutput = root.querySelector('[data-role=mainsOutput]');
    const mainsHint = root.querySelector('[data-role=mainsHint]');
    const micOnBox = root.querySelector('[data-role=micOn]');
    const micInput = root.querySelector('[data-role=micInput]');
    const micLevel = root.querySelector('[data-role=micLevel]');
    const micHint = root.querySelector('[data-role=micHint]');
    const AD = window.AudioDevices;
    const store = AD.createStore(localStorage);
    function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }
    // refills a device list, keeping the saved choice when that device is still there
    function fillSelect(sel, devices, firstLabel, noun, saved) {
      if (!sel) return '';
      sel.innerHTML = '<option value="">' + firstLabel + '</option>' + devices.map((d, i) =>
        `<option value="${esc(d.deviceId)}">${esc(d.label || noun + ' ' + (i + 1))}</option>`).join('');
      sel.value = AD.resolveDevice(devices, saved);
      return sel.value;
    }
    // Chrome 110+ can send the whole AudioContext (the mains) to one device; the monitor is its own media element.
    const mainsSupported = typeof ctx.setSinkId === 'function';
    const monitorSupported = typeof monitorElement.setSinkId === 'function';
    async function loadDevices() {
      if (!navigator.mediaDevices) return;
      const dev = await AD.listDevices(navigator.mediaDevices);
      // Without a media permission Chrome hides labels and most ids, so the lists collapse to one blank entry.
      const mon = fillSelect(monitorOutput, dev.outputs, 'Default audio output', 'Audio output', monitorOutput && monitorOutput.value || store.device('monitor'));
      const mains = fillSelect(mainsOutput, dev.outputs, 'Default audio output', 'Audio output', mainsOutput && mainsOutput.value || store.device('mains'));
      const mic = fillSelect(micInput, dev.inputs, 'Default microphone', 'Microphone', micInput && micInput.value || store.device('mic'));
      if (monitorHint) {
        monitorHint.textContent = dev.outputsHidden
          ? 'Only some devices are visible. Click "Show all devices" and allow audio access to list every device.'
          : dev.outputs.length + ' output' + (dev.outputs.length === 1 ? '' : 's') + ' and ' + dev.inputs.length + ' input' + (dev.inputs.length === 1 ? '' : 's') + ' found. Plug in a device and it will appear here.';
      }
      if (mainsHint) mainsHint.textContent = mainsSupported ? '' : 'This browser cannot send the mains to a separate output. Use the desktop app or a recent Chrome.';
      if (monitorOutput && !monitorSupported) monitorOutput.title = 'This browser does not support selecting a separate audio output.';
      if (mon) await AD.setOutput(monitorElement, mon);
      if (mains && mainsSupported) await AD.setOutput(ctx, mains);
      if (micOn() && mic !== activeMicId) startMic();   // the chosen microphone came back or changed
    }
    // Asking for the microphone briefly is what unlocks device names and the full device lists.
    async function unlockDevices() {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach(t => t.stop());
        } catch (e) {
          if (monitorHint) monitorHint.textContent = 'Audio access was blocked. Allow the microphone for this site in the browser settings to see all devices.';
        }
      }
      await loadDevices();
      // Chrome can also prompt for one specific output device.
      if (navigator.mediaDevices && navigator.mediaDevices.selectAudioOutput && monitorOutput && monitorOutput.options.length <= 1) {
        try {
          const d = await navigator.mediaDevices.selectAudioOutput();
          await loadDevices();
          monitorOutput.value = d.deviceId;
          monitorOutput.dispatchEvent(new Event('change'));
        } catch (e) {}
      }
    }
    // Microphone: input -> level -> mains, after the limiter so it stays clear of the crossfader and the cue.
    let micStream = null, micSource = null, activeMicId = null;
    micGain = ctx.createGain(); micGain.gain.value = store.micLevel(); micGain.connect(postMaster);
    const micOn = () => !!(micOnBox && micOnBox.checked);
    function stopMic() {
      if (micSource) { try { micSource.disconnect(); } catch (e) {} micSource = null; }
      if (micStream) { micStream.getTracks().forEach(t => t.stop()); micStream = null; }
      activeMicId = null;
    }
    async function startMic() {
      stopMic();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (micHint) micHint.textContent = 'This browser cannot open a microphone.';
        if (micOnBox) micOnBox.checked = false;
        return;
      }
      const wanted = micInput ? micInput.value : '';
      try {
        micStream = await navigator.mediaDevices.getUserMedia(AD.micConstraints(wanted));
        if (!micOn()) { stopMic(); return; }   // switched off while the browser was asking
        micSource = ctx.createMediaStreamSource(micStream);
        micSource.connect(micGain);
        activeMicId = wanted;
        if (micHint) micHint.textContent = 'Microphone is live on the mains.';
      } catch (e) {
        if (micHint) micHint.textContent = 'Could not open the microphone. Allow it for this site in the browser settings.';
        if (micOnBox) { micOnBox.checked = false; store.setMicOn(false); }
      }
    }
    if (micOnBox) {
      micOnBox.checked = store.micOn();
      micOnBox.addEventListener('change', () => {
        store.setMicOn(micOnBox.checked);
        if (micOnBox.checked) startMic(); else { stopMic(); if (micHint) micHint.textContent = 'Microphone is off.'; }
      });
    }
    if (micInput) micInput.addEventListener('change', () => {
      store.setDevice('mic', micInput.value);
      if (micOn()) startMic();
    });
    if (micLevel) {
      micLevel.value = store.micLevel();
      micLevel.addEventListener('input', () => {
        micGain.gain.setTargetAtTime(AD.clampLevel(micLevel.value), ctx.currentTime, 0.01);
      });
      micLevel.addEventListener('change', () => {
        micGain.gain.setTargetAtTime(AD.clampLevel(micLevel.value), ctx.currentTime, 0.01);
        store.setMicLevel(micLevel.value);
      });
    }
    // Streaming: tap the mains after the limiter (the mic joins there too) and send it to Icecast through the desk server.
    (function () {
      const IS = window.IcecastStream;
      const q = r => root.querySelector('[data-role=' + r + ']');
      const f = { host: q('strHost'), port: q('strPort'), mount: q('strMount'), password: q('strPassword'), bitrate: q('strBitrate'), tls: q('strTls') };
      const statusEl = q('strStatus'), toggle = q('strToggle');
      if (!IS || !toggle || typeof MediaRecorder === 'undefined') { if (statusEl) statusEl.textContent = 'This browser cannot stream.'; if (toggle) toggle.disabled = true; return; }
      const sstore = IS.createStore(localStorage), saved = sstore.load();
      f.host.value = saved.host; f.port.value = saved.port; f.mount.value = saved.mount; f.password.value = saved.password;
      f.bitrate.value = saved.bitrate; f.tls.checked = !!saved.tls;
      const read = () => ({ host: f.host.value.trim(), port: f.port.value, mount: f.mount.value.trim(), password: f.password.value, bitrate: f.bitrate.value, tls: f.tls.checked, name: saved.name });
      const streamDestination = ctx.createMediaStreamDestination();
      postMaster.connect(streamDestination);
      const streamer = IS.createStreamer({
        stream: streamDestination.stream, MediaRecorder: MediaRecorder, fetch: (u, o) => fetch(u, o),
        onStatus: (text, state) => {
          statusEl.textContent = text; statusEl.classList.toggle('ok', state === 'live');
          if (!streamer.isActive()) toggle.textContent = 'Go live';
        }
      });
      Object.keys(f).forEach(k => f[k].addEventListener('change', () => sstore.save(read())));
      toggle.addEventListener('click', async () => {
        if (streamer.isActive()) { await streamer.stop(); toggle.textContent = 'Go live'; return; }
        const cfg = read(); sstore.save(cfg);
        toggle.disabled = true;
        const ok = await streamer.start(cfg);
        toggle.disabled = false;
        toggle.textContent = ok ? 'Stop streaming' : 'Go live';
      });
    })();
    if (monitorRefresh) monitorRefresh.addEventListener('click', unlockDevices);
    if (navigator.mediaDevices) {
      navigator.mediaDevices.addEventListener && navigator.mediaDevices.addEventListener('devicechange', loadDevices);
      loadDevices();
      // If the permission was granted earlier, labels are available now, so refresh silently when settings open.
      root.querySelector('[data-role=openSettings]').addEventListener('click', loadDevices);
    }
    if (monitorOutput) monitorOutput.addEventListener('change', async () => {
      if (!monitorSupported) return;
      if (await AD.setOutput(monitorElement, monitorOutput.value)) { store.setDevice('monitor', monitorOutput.value); monitorOutput.title = ''; }
      else monitorOutput.title = 'Could not switch monitor output.';
    });
    if (mainsOutput) mainsOutput.addEventListener('change', async () => {
      if (!mainsSupported) return;
      if (await AD.setOutput(ctx, mainsOutput.value)) { store.setDevice('mains', mainsOutput.value); mainsOutput.title = ''; if (mainsHint) mainsHint.textContent = ''; }
      else { mainsOutput.title = 'Could not switch mains output.'; if (mainsHint) mainsHint.textContent = 'Could not switch the mains output.'; }
    });

    // live animation: VU meters, overview and zoomed waveforms, loops, stems, readouts
    const scope = root.querySelector('[data-role=scope]') || document.createElement('canvas');
    const spec = root.querySelector('[data-role=spectrum]') || document.createElement('canvas');
    const td = new Uint8Array(analyser.fftSize), fd = new Uint8Array(analyser.frequencyBinCount);
    let lastFrame = 0;
    function frame(ts) {
      // meters and scope redraw at the rate the playback mode asks for, and not at all while the window is hidden
      const mode = PP ? PP.settings(playbackMode) : { frameMs: 16, scope: true };
      if (document.hidden || ts - lastFrame < mode.frameMs - 2) { requestAnimationFrame(frame); return; }
      lastFrame = ts;
      DECK_IDS.forEach(id => paintVu(root.querySelector(`[data-vu=vol${id.toUpperCase()}]`), meterLevel(decks[id].meter)));
      paintVu(root.querySelector('[data-vu=master]'), meterLevel(analyser));
      if (!mode.scope) { requestAnimationFrame(frame); return; }   // Safe mode: no scope or spectrum
      const s = fit(scope); analyser.getByteTimeDomainData(td);
      s.g.strokeStyle = '#00e5ff'; s.g.lineWidth = 1.5; s.g.beginPath();
      for (let i = 0; i < td.length; i++) {
        const x = (i / td.length) * s.w, y = (td[i] / 255) * s.h;
        i ? s.g.lineTo(x, y) : s.g.moveTo(x, y);
      }
      s.g.stroke();
      const p = fit(spec); analyser.getByteFrequencyData(fd);
      const bars = 64;
      for (let i = 0; i < bars; i++) {
        const idx = Math.floor(Math.pow(i / bars, 2) * fd.length);
        const v = fd[idx] / 255, bh = Math.max(1, v * p.h);
        p.g.fillStyle = `hsl(${320 - v * 150}, 90%, 60%)`;
        p.g.fillRect(i * (p.w / bars) + 1, p.h - bh, p.w / bars - 2, bh);
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    // optional rekordbox import panel (rekordbox.js + rekordbox_import.js)
    if (window.RekordboxPanel) window.RekordboxPanel.mount(root);
    if (window.DJControls) registerControls(root, window.DJControls);
    // lets add-ons (mapping panel, gesture input) hook in once the desk is live
    document.dispatchEvent(new CustomEvent('djdesk:ready', { detail: { root, controls: window.DJControls || null } }));

    // put the decks back as they were before the last refresh, then keep saving
    if (DS) {
      const store = DS.createStore((() => { try { return window.localStorage; } catch (e) { return null; } })());
      try { restoreDesk(root, store.load()); } catch (e) { console.warn('deck state restore failed', e); store.clear(); }
      startDeckStateSaving(root, store);
    }

    setInterval(() => {
      DECK_IDS.forEach(id => {
        const deck = decks[id];
        enforceLoop(deck);
        autoSyncTick(deck);
        syncStems(deck);
        deck.root.querySelector('[data-f=time]').textContent = fmt(deck.audio.currentTime) + ' / ' + fmt(deck.audio.duration);
        const showPaused = deck.scratching ? !deck.scratchWasPlaying : deck.audio.paused;
        const playBtn = deck.root.querySelector('[data-act=play]');
        playBtn.textContent = showPaused ? '▶' : '❚❚';
        playBtn.classList.toggle('is-playing', !showPaused);
        deck.root.classList.toggle('is-playing', !showPaused);
        spinJog(deck);
        // a deck that is hidden (2-deck layout) or at rest only redraws when something it shows changed
        if (!deck.root.offsetParent || document.hidden) return;
        const V = deck.view || {}, LP = deck.loop || {};
        const sig = [deck.audio.currentTime, V.start, V.zoom, LP.inT, LP.outT, LP.on, !!deck.env,
                     deck.track && deck.track.file, deck.root.clientWidth, deck.root.clientHeight, deck.cuePt].join('|');
        const now = performance.now();
        if (PP && !PP.needsRedraw(!deck.audio.paused, sig, deck.drawSig, now - (deck.drawAt || 0), 500)) return;
        deck.drawSig = sig; deck.drawAt = now;
        drawOverview(deck);
        drawWave(deck);
      });
    }, 60);
    // every few seconds, warm up the track Autofill would pick next (file into memory, waveform decoded when idle)
    setInterval(preloadNext, 4000);
  }

  window.initDjDesk = initDjDesk;

  // Add tracks from another source (e.g. a rekordbox import). A track whose `file` is already in the library
  // is merged: it gains the rekordbox cues, phrases and beat grid, and the rekordbox waveform where it has none.
  window.djAddTracks = function (list) {
    if (!lib) return 0;
    let added = 0;
    (list || []).forEach(t => {
      const have = lib.get(t.file);
      if (!have) { lib.set(t.file, t); added++; return; }
      have.rbCues = t.rbCues; have.phrases = t.phrases; have.rekordbox = t.rekordbox;
      if (t.beats && t.beats.length) { have.beats = t.beats; have.rbGrid = true; }
      if (!have.wave && t.wave) have.wave = t.wave;
      if (!have.bpm && t.bpm) have.bpm = t.bpm;
    });
    fillTrackPickers();
    DECK_IDS.forEach(id => { if (decks[id].track) refreshPads(decks[id]); });
    return added;
  };
  window.djHasTrack = file => !!(lib && lib.get(file));

  // For the dashboard: what each deck holds, and loading a track into a deck
  window.djDecks = function () {
    if (!decks) return [];
    const four = !!document.querySelector('.dj-desk.four');
    return DECK_IDS.map((id, i) => {
      const d = decks[id];
      return { id, visible: four || i < 2, file: d.track ? d.track.file : null, playing: !d.audio.paused,
               time: d.audio.currentTime || 0, duration: d.audio.duration || 0, bpm: effBpm(d), master: syncMaster === id };
    });
  };
  // Read-only snapshot for the practice drills (drills.js): the beat grid, cue points and loop of each deck.
  // Nothing here changes the desk. `beats` is the track's own grid array, so callers must not modify it.
  window.djDrillState = function () {
    if (!decks) return [];
    const four = !!document.querySelector('.dj-desk.four');
    return DECK_IDS.map((id, i) => {
      const d = decks[id], t = d.track;
      const cues = t ? Object.assign({}, cuesFor(t.file)) : {};
      return { id, visible: four || i < 2, file: t ? t.file : null, playing: !d.audio.paused,
               time: d.audio.currentTime || 0, duration: d.audio.duration || 0,
               bpm: effBpm(d), trackBpm: t && t.bpm ? t.bpm : null, rate: d.audio.playbackRate || 1,
               beats: t && t.beats && t.beats.length > 1 ? t.beats : null, master: syncMaster === id,
               cuePt: d.cuePt || 0, cues, loop: { on: !!d.loop.on, inT: d.loop.inT, outT: d.loop.outT } };
    });
  };
  window.djLoadDeck = function (file, id) {
    if (!decks || !lib || !lib.get(file)) return false;
    const four = !!document.querySelector('.dj-desk.four');
    let deck;
    if (id === 'free') {
      const idle = DECK_IDS.slice(0, four ? 4 : 2).map(x => decks[x]).filter(d => d.audio.paused);
      deck = idle.find(d => !d.track) || idle[0];
      if (!deck) return false;
    } else {
      deck = decks[id];
      if (!deck) return false;
    }
    load(lib, deck, file);
    return deck.id;
  };

  // Used by the dashboard's play buttons and drag-and-drop: load a library track onto a free deck and start it.
  window.djPlay = function (file) {
    if (!decks || !lib || !lib.get(file)) return false;
    const countSel = document.querySelector('[data-role=deckCount]');
    const visible = countSel && countSel.value === '4' ? ['a', 'b', 'c', 'd'] : ['a', 'b'];
    const free = visible.find(id => !decks[id].track || decks[id].audio.paused) || visible[0];
    const deck = decks[free];
    load(lib, deck, file);
    if (ctx.state === 'suspended') ctx.resume();
    deck.audio.play();
    return true;
  };
  window.djCue = function (file) {
    if (!decks || !lib || !lib.get(file)) return false;
    const countSel = document.querySelector('[data-role=deckCount]');
    const visible = countSel && countSel.value === '4' ? ['a', 'b', 'c', 'd'] : ['a', 'b'];
    let deck = visible.map(id => decks[id]).find(d => d.track && d.track.file === file);
    if (!deck) {
      deck = visible.map(id => decks[id]).find(d => !d.track || d.audio.paused) || decks[visible[0]];
      load(lib, deck, file);
    }
    toggleMonitorCue(deck);
    const cueBtn = deck.root.querySelector('[data-act=cue]');
    if (cueBtn) cueBtn.classList.toggle('on', deck.cueOn);
    return true;
  };
})();
