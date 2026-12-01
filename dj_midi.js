/* Web MIDI input source for the DJ Desk.

   Turns MIDI messages into DJControls.input() calls with stable keys:
     midi:note:<channel>:<note>   kind 'btn'  (1 on note-on, 0 on note-off / velocity 0)
     midi:cc:<channel>:<number>   kind 'abs'  (value / 127, raw 7-bit value in meta.raw for relative encoders)
     midi:pb:<channel>            kind 'abs'  (14-bit pitch bend / 16383)
   Keys leave out the device name so a mapping keeps working when a controller is re-plugged or renamed.

   Also sends LED feedback: a mapped note or CC is lit (127) while its toggle is on or its deck is playing.
   Exposes window.DJMidi. Needs dj_controls.js loaded first. */
(function () {
  'use strict';
  const listeners = [];
  let access = null, lastInput = null;
  const feedbackSent = new Map();   // mapping key -> last value sent

  function C() { return window.DJControls; }
  function emit() { listeners.forEach(fn => { try { fn(state()); } catch (e) { console.error(e); } }); }
  function onChange(fn) { listeners.push(fn); }
  function supported() { return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function'; }

  function state() {
    const ins = access ? Array.from(access.inputs.values()) : [];
    const outs = access ? Array.from(access.outputs.values()) : [];
    return {
      supported: supported(),
      enabled: !!access,
      inputs: ins.map(p => ({ id: p.id, name: p.name, manufacturer: p.manufacturer, state: p.state })),
      outputs: outs.map(p => ({ id: p.id, name: p.name, state: p.state })),
      lastInput,
    };
  }

  // parse one MIDI message into a DJControls input
  function handle(data, deviceName) {
    if (!data || data.length < 2) return;
    const status = data[0] & 0xf0, ch = (data[0] & 0x0f) + 1, d1 = data[1], d2 = data.length > 2 ? data[2] : 0;
    let key, value, meta;
    if (status === 0x90 || status === 0x80) {
      key = `midi:note:${ch}:${d1}`;
      value = status === 0x90 && d2 > 0 ? 1 : 0;
      meta = { kind: 'btn', label: `Note ${d1} · ch ${ch}`, device: deviceName, source: 'midi' };
    } else if (status === 0xb0) {
      key = `midi:cc:${ch}:${d1}`;
      value = d2 / 127;
      meta = { kind: 'abs', raw: d2, label: `CC ${d1} · ch ${ch}`, device: deviceName, source: 'midi' };
    } else if (status === 0xe0) {
      key = `midi:pb:${ch}`;
      value = ((d2 << 7) | d1) / 16383;
      meta = { kind: 'abs', label: `Pitch bend · ch ${ch}`, device: deviceName, source: 'midi' };
    } else {
      return;
    }
    lastInput = { key, value, label: meta.label, device: deviceName, at: Date.now() };
    if (C()) C().input(key, value, meta);
    emit();
  }

  function attach() {
    if (!access) return;
    access.inputs.forEach(port => { port.onmidimessage = e => handle(e.data, port.name); });
  }

  async function enable() {
    if (access) return state();
    if (!supported()) throw new Error('This browser has no Web MIDI. Use Chrome, Edge or Opera, or Firefox with the Web MIDI add-on permission.');
    access = await navigator.requestMIDIAccess({ sysex: false });
    access.onstatechange = () => { attach(); emit(); };
    attach();
    try { localStorage.setItem('djMidiEnabled', '1'); } catch (e) {}
    startFeedback();
    emit();
    return state();
  }
  function disable() {
    if (access) access.inputs.forEach(p => { p.onmidimessage = null; });
    access = null;
    try { localStorage.removeItem('djMidiEnabled'); } catch (e) {}
    emit();
  }

  // ---- LED feedback ----
  // polls mapped toggles (and play buttons, whose state is the deck playing) and sends changes only
  let feedbackTimer = null;
  function startFeedback() {
    if (feedbackTimer) return;
    feedbackTimer = setInterval(sendFeedback, 150);
  }
  function sendFeedback() {
    const ctl = C();
    if (!access || !ctl || !access.outputs.size) return;
    ctl.getMappings().forEach(m => {
      if (!/^midi:(note|cc):/.test(m.key) || !ctl.has(m.control)) return;
      const def = ctl.list().find(d => d.id === m.control);
      let on;
      if (def.kind === 'toggle') on = !!ctl.get(m.control);
      else if (/\.play$/.test(m.control)) on = !!ctl.get(m.control);
      else return;
      const v = on ? 127 : 0;
      if (feedbackSent.get(m.key) === v) return;
      feedbackSent.set(m.key, v);
      const [, type, ch, num] = m.key.split(':');
      const status = (type === 'note' ? 0x90 : 0xb0) | (Number(ch) - 1);
      access.outputs.forEach(out => { try { out.send([status, Number(num), v]); } catch (e) {} });
    });
  }

  window.DJMidi = { supported, enable, disable, state, onChange, _handle: handle };

  // reconnect automatically if MIDI was turned on in an earlier session
  let wasOn = false;
  try { wasOn = localStorage.getItem('djMidiEnabled') === '1'; } catch (e) {}
  if (wasOn && supported()) enable().catch(() => {});
})();
