/* DJ Desk control layer: one registry of named controls, and a source-agnostic mapping engine.

   Controls are registered by the engine (dj_engine.js) and driven by any input source:
   MIDI (dj_midi.js), keyboard, Leap Motion gestures, or code. Sources call DJControls.input(key, value, meta)
   with a stable key such as 'midi:cc:1:7' or 'leap:right.pinch'; user mappings turn that into control changes.

   Control kinds
     range    continuous value between min and max (set / setNorm / get)
     button   momentary action (press / release / trigger)
     toggle   on/off state (press flips it; set(true|false))
     encoder  relative only, e.g. a jog wheel (turn(delta))

   Input kinds (meta.kind)
     abs   value is 0..1 (a knob or fader position)
     btn   value is 1 for down, 0 for up
     rel   value is a signed step count (an endless encoder)

   Works in the browser (window.DJControls) and in Node (module.exports) so it can be unit tested. */
(function (global) {
  'use strict';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const STORAGE_KEY = 'djControlMappings';

  function createControls(opts) {
    opts = opts || {};
    const storage = opts.storage !== undefined ? opts.storage : (typeof localStorage !== 'undefined' ? localStorage : null);
    const controls = new Map();          // id -> definition
    const listeners = { change: [], learn: [], mappings: [], input: [] };
    let mappings = [];
    let learnTarget = null;              // control id waiting for an input during learn
    let learnArmed = false;              // learn mode on (waiting for a control to be picked)
    let shift = false;
    const pickup = new Map();            // mapping id -> last hardware value, for soft takeover
    const held = new Map();              // input key -> control id pressed, so release goes to the same control

    function emit(type, ...args) { (listeners[type] || []).forEach(fn => { try { fn(...args); } catch (e) { console.error(e); } }); }
    function on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); return () => off(type, fn); }
    function off(type, fn) { listeners[type] = (listeners[type] || []).filter(f => f !== fn); }

    // ---- registry ----
    function define(def) {
      if (!def || !def.id) throw new Error('control needs an id');
      const d = Object.assign({ kind: 'button', label: def.id, group: def.id.split('.').slice(0, 2).join('.') }, def);
      if (d.kind === 'range') {
        if (d.min === undefined) d.min = 0;
        if (d.max === undefined) d.max = 1;
        if (d.def === undefined) d.def = d.min;
      }
      controls.set(d.id, d);
      return d;
    }
    function list() {
      return Array.from(controls.values()).map(d => ({ id: d.id, label: d.label, group: d.group, kind: d.kind, min: d.min, max: d.max, def: d.def }));
    }
    function has(id) { return controls.has(id); }
    function ctl(id) {
      const d = controls.get(id);
      if (!d) throw new Error('unknown control ' + id);
      return d;
    }

    function get(id) {
      const d = ctl(id);
      if (d.get) return d.get();
      return d.kind === 'toggle' ? false : d.def;
    }
    function changed(id) { emit('change', id, get(id)); }

    function set(id, v) {
      const d = ctl(id);
      if (d.kind === 'range') v = clamp(Number(v), d.min, d.max);
      else if (d.kind === 'toggle') v = !!v;
      if (d.set) d.set(v);
      else if (d.kind === 'toggle' && d.press && get(id) !== v) d.press();
      changed(id);
    }
    function norm(id) {
      const d = ctl(id);
      if (d.kind !== 'range') return get(id) ? 1 : 0;
      return (get(id) - d.min) / (d.max - d.min);
    }
    function setNorm(id, n) {
      const d = ctl(id);
      if (d.kind === 'range') set(id, d.min + clamp(n, 0, 1) * (d.max - d.min));
      else if (d.kind === 'toggle') set(id, n >= 0.5);
      else if (n >= 0.5) trigger(id);
    }
    function press(id) {
      const d = ctl(id);
      if (d.kind === 'toggle') { if (d.press) d.press(); else set(id, !get(id)); }
      else if (d.kind === 'range') set(id, d.def);   // a button on a range control resets it
      else if (d.press) d.press();
      changed(id);
    }
    function release(id) {
      const d = ctl(id);
      if (d.release) { d.release(); changed(id); }
    }
    function trigger(id) { press(id); release(id); }
    function turn(id, delta) {
      const d = ctl(id);
      if (d.turn) { d.turn(delta); changed(id); return; }
      if (d.kind === 'range') {
        const step = d.step || (d.max - d.min) / 128;
        set(id, get(id) + delta * step);
      } else if (delta) trigger(id);
    }

    // ---- mappings ----
    // { id, key, control, mode, shift, invert, takeover, label }
    //   mode: 'absolute' | 'relative' | 'button' | 'toggle-hold'
    //   shift: true = only while shift is held, false = only while not held, undefined = either
    function load() {
      if (!storage) return;
      try { mappings = JSON.parse(storage.getItem(STORAGE_KEY) || '[]').filter(m => m && m.key && m.control); }
      catch (e) { mappings = []; }
    }
    function save() {
      if (storage) { try { storage.setItem(STORAGE_KEY, JSON.stringify(mappings)); } catch (e) {} }
      emit('mappings', mappings.slice());
    }
    function getMappings() { return mappings.map(m => Object.assign({}, m)); }
    function setMappings(list) {
      mappings = (list || []).filter(m => m && m.key && m.control).map(m => Object.assign({ id: uid() }, m));
      pickup.clear();
      save();
    }
    function addMapping(m) {
      const entry = Object.assign({ id: uid(), mode: defaultMode(m.control, m.inputKind), takeover: true }, m);
      // one input key (per shift layer) drives one control: replace an older binding of the same key
      mappings = mappings.filter(x => !(x.key === entry.key && !!x.shift === !!entry.shift));
      mappings.push(entry);
      save();
      return entry;
    }
    function updateMapping(id, patch) {
      const m = mappings.find(x => x.id === id);
      if (!m) return;
      Object.assign(m, patch);
      pickup.delete(id);
      save();
    }
    function removeMapping(id) { mappings = mappings.filter(m => m.id !== id); pickup.delete(id); save(); }
    function clearMappings(prefix) {
      mappings = prefix ? mappings.filter(m => !m.key.startsWith(prefix)) : [];
      pickup.clear();
      save();
    }
    function uid() { return 'm' + Math.random().toString(36).slice(2, 9); }

    function defaultMode(controlId, inputKind) {
      const d = controls.get(controlId);
      if (inputKind === 'rel') return 'relative';
      if (!d) return inputKind === 'abs' ? 'absolute' : 'button';
      if (d.kind === 'encoder') return 'relative';
      if (d.kind === 'range' && inputKind === 'abs') return 'absolute';
      return 'button';
    }

    // ---- learn ----
    // learn(true) arms learn mode; pickLearnTarget(id) chooses the control; the next input binds to it.
    function learn(onOff) {
      learnArmed = !!onOff;
      if (!learnArmed) learnTarget = null;
      emit('learn', { armed: learnArmed, target: learnTarget });
    }
    function pickLearnTarget(id) {
      if (!controls.has(id)) return;
      learnArmed = true;
      learnTarget = id;
      emit('learn', { armed: true, target: id });
    }
    function learnState() { return { armed: learnArmed, target: learnTarget }; }

    // ---- input entry point for every source ----
    // value: 'abs' 0..1, 'btn' 1/0, 'rel' signed steps. meta: { kind, label, device }
    function input(key, value, meta) {
      meta = meta || {};
      const kind = meta.kind || 'abs';
      emit('input', key, value, meta);

      if (learnTarget) {
        // ignore button releases and tiny jitter so a press binds on the way down
        if (kind === 'btn' && !value) return;
        const entry = addMapping({ key, control: learnTarget, inputKind: kind, label: meta.label || key, shift: shift || undefined });
        if (kind === 'abs') pickup.set(entry.id, value);   // the learning move counts as the knob's position
        const done = learnTarget;
        learnTarget = null;
        emit('learn', { armed: learnArmed, target: null, bound: { control: done, key, mapping: entry } });
        return;
      }

      // a button release goes back to whatever the press reached, even if shift changed in between
      if (kind === 'btn' && !value && held.has(key)) {
        const ids = held.get(key);
        held.delete(key);
        ids.forEach(r => apply(r.m, value, kind, true, meta));
        return;
      }

      const hits = mappings.filter(m => m.key === key && (m.shift === undefined || !!m.shift === shift));
      // prefer the shift-specific mapping over an 'either' mapping on the same key
      const specific = hits.filter(m => m.shift !== undefined);
      const use = specific.length ? specific : hits;
      if (kind === 'btn' && value) held.set(key, use.map(m => ({ m })));
      use.forEach(m => apply(m, value, kind, false, meta));
    }

    function apply(m, value, kind, isRelease, meta) {
      if (!controls.has(m.control)) return;
      const d = controls.get(m.control);
      if (d.id === 'mixer.shift') {                     // the shift modifier is handled here, not by the engine
        shift = kind === 'btn' ? !!value : value >= 0.5;
        if (d.set) d.set(shift);
        changed(d.id);
        return;
      }
      if (m.mode === 'absolute' && kind === 'abs') {
        let n = m.invert ? 1 - value : value;
        if (d.kind !== 'range') { setNorm(d.id, n); return; }
        if (m.takeover !== false && !takeoverOk(m, n, norm(d.id))) return;
        setNorm(d.id, n);
      } else if (m.mode === 'relative' || kind === 'rel') {
        // a source sending 7-bit values (MIDI) passes meta.raw so the encoder style can be decoded here
        let delta = kind === 'rel' ? value
          : meta.raw !== undefined ? decodeRelative(meta.raw, m.relStyle)
          : (value - 0.5) * 2;
        if (m.invert) delta = -delta;
        delta *= (m.sensitivity || 1);
        turn(d.id, delta);
      } else {                                           // button
        const down = kind === 'btn' ? !!value : value >= 0.5;
        if (d.kind === 'button') {
          if (down && !isRelease) press(d.id);
          else release(d.id);
        } else if (down && !isRelease) {
          press(d.id);
        } else if (m.mode === 'toggle-hold' && d.kind === 'toggle') {
          press(d.id);                                  // momentary toggle: flips back on release
        }
      }
    }

    // soft takeover: an absolute control only grabs the value once the hardware reaches it,
    // so a knob that is out of step does not make the sound jump
    function takeoverOk(m, n, current) {
      const last = pickup.get(m.id);
      pickup.set(m.id, n);
      if (Math.abs(n - current) < 0.04) return true;
      if (last === undefined) return Math.abs(n - current) < 0.1;
      if (Math.abs(last - current) < 0.04) return true;  // already in step on the previous message: follow freely
      return (last - current) * (n - current) <= 0;  // crossed the software value between two messages
    }

    function isShift() { return shift; }
    function setShift(v) { shift = !!v; }

    load();
    return {
      define, list, has, get, set, norm, setNorm, press, release, trigger, turn,
      input, learn, pickLearnTarget, learnState,
      getMappings, setMappings, addMapping, updateMapping, removeMapping, clearMappings, load,
      isShift, setShift, on, off,
      _defaultMode: defaultMode,
    };
  }

  // decode a 7-bit relative encoder value into a signed step count
  function decodeRelative(raw, style) {
    if (style === 'offset64') return raw - 64;                     // 64 = no change, 65 = +1, 63 = -1
    if (style === 'signbit') return raw & 64 ? -(raw & 63) : raw;  // bit 6 is the sign
    return raw > 63 ? raw - 128 : raw;                             // two's complement: 1 = +1, 127 = -1
  }

  const api = { createControls, decodeRelative };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') {
    global.DJControlsLib = api;
    if (!global.DJControls) global.DJControls = createControls();
  }
})(typeof window !== 'undefined' ? window : globalThis);
