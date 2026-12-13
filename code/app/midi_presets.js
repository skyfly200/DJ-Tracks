/* MIDI controller presets for the DJ Desk. A preset is a list of mappings (input key -> control) that the
   mapping panel loads in one step ("Load preset"). Loading replaces the current mappings.

   Korg nanoKONTROL Studio: default CC layout (the Korg Kontrol Editor layout used in algorithmic-sketchbook),
   MIDI channel 1. NOT yet checked on hardware. If the unit sends other numbers, use "Learn by clicking" to change them.

   Layout (decks A and B):
     Faders 1-2: channel volume A, B.   Faders 3-4: tempo A, B.   Fader 5: crossfader.   Fader 8: master.
     Knobs 1-3: EQ high, mid, low (A).  Knob 4: FX amount (A).   Knobs 5-8: the same for B.   Knob 9: unassigned.
     S1-S2: headphone cue (PFL) A, B.   S3-S4: sync A, B.
     M1-M4: hot cues 1-4 on A.          M5-M8: hot cues 1-4 on B.
     R1-R4: loop in, loop out, 4-beat loop, clear loop (A).   R5-R8: the same for B.
     PLAY: play/pause A.   STOP: play/pause B.   REW / FF: nudge A back / forward.   CYCLE: loop on/off A.
     TRACK left / right: beat jump A back / forward.   Transport markers and REC: unassigned.

   Loads in both browsers and in Node (module.exports) so it can be unit tested. */
(function (global) {
  'use strict';

  const CH = 1;                                    // MIDI channel (1-16), as dj_midi.js reports it
  const cc = n => 'midi:cc:' + CH + ':' + n;
  // a fader or knob: absolute position mapped onto a range control, with soft takeover
  const pos = (n, control, label) => ({ key: cc(n), control, inputKind: 'abs', mode: 'absolute', takeover: true, label });
  // a button sent as CC (127 on press, 0 on release)
  const btn = (n, control, label) => ({ key: cc(n), control, inputKind: 'abs', mode: 'button', label });

  const KORG = [
    pos(0, 'deck.a.vol', 'Fader 1 · channel volume A'),
    pos(1, 'deck.b.vol', 'Fader 2 · channel volume B'),
    pos(2, 'deck.a.tempo', 'Fader 3 · tempo A'),
    pos(3, 'deck.b.tempo', 'Fader 4 · tempo B'),
    pos(4, 'mixer.crossfader', 'Fader 5 · crossfader'),
    pos(7, 'mixer.master', 'Fader 8 · master volume'),
    pos(16, 'deck.a.eq.high', 'Knob 1 · EQ high A'),
    pos(17, 'deck.a.eq.mid', 'Knob 2 · EQ mid A'),
    pos(18, 'deck.a.eq.low', 'Knob 3 · EQ low A'),
    pos(19, 'deck.a.fx.amount', 'Knob 4 · FX amount A'),
    pos(20, 'deck.b.eq.high', 'Knob 5 · EQ high B'),
    pos(21, 'deck.b.eq.mid', 'Knob 6 · EQ mid B'),
    pos(22, 'deck.b.eq.low', 'Knob 7 · EQ low B'),
    pos(23, 'deck.b.fx.amount', 'Knob 8 · FX amount B'),
    btn(32, 'deck.a.pfl', 'S1 · headphone cue A'),
    btn(33, 'deck.b.pfl', 'S2 · headphone cue B'),
    btn(34, 'deck.a.sync', 'S3 · sync A'),
    btn(35, 'deck.b.sync', 'S4 · sync B'),
    btn(48, 'deck.a.hotcue.1', 'M1 · hot cue 1 A'), btn(49, 'deck.a.hotcue.2', 'M2 · hot cue 2 A'),
    btn(50, 'deck.a.hotcue.3', 'M3 · hot cue 3 A'), btn(51, 'deck.a.hotcue.4', 'M4 · hot cue 4 A'),
    btn(52, 'deck.b.hotcue.1', 'M5 · hot cue 1 B'), btn(53, 'deck.b.hotcue.2', 'M6 · hot cue 2 B'),
    btn(54, 'deck.b.hotcue.3', 'M7 · hot cue 3 B'), btn(55, 'deck.b.hotcue.4', 'M8 · hot cue 4 B'),
    btn(64, 'deck.a.loop.in', 'R1 · loop in A'), btn(65, 'deck.a.loop.out', 'R2 · loop out A'),
    btn(66, 'deck.a.loop.beat.4', 'R3 · 4-beat loop A'), btn(67, 'deck.a.loop.clear', 'R4 · clear loop A'),
    btn(68, 'deck.b.loop.in', 'R5 · loop in B'), btn(69, 'deck.b.loop.out', 'R6 · loop out B'),
    btn(70, 'deck.b.loop.beat.4', 'R7 · 4-beat loop B'), btn(71, 'deck.b.loop.clear', 'R8 · clear loop B'),
    btn(41, 'deck.a.play', 'PLAY · play/pause A'),
    btn(42, 'deck.b.play', 'STOP · play/pause B'),
    btn(43, 'deck.a.nudge.back', 'REW · nudge A back'),
    btn(44, 'deck.a.nudge.fwd', 'FF · nudge A forward'),
    btn(46, 'deck.a.loop.toggle', 'CYCLE · loop on/off A'),
    btn(58, 'deck.a.beatjump.back', 'TRACK ◀ · beat jump A back'),
    btn(59, 'deck.a.beatjump.fwd', 'TRACK ▶ · beat jump A forward'),
  ];

  const PRESETS = {
    'korg-nanokontrol-studio': {
      id: 'korg-nanokontrol-studio',
      label: 'Korg nanoKONTROL Studio (default CC layout, not yet checked on hardware)',
      mappings: KORG,
    },
  };

  // copies, so the caller can change them without touching the preset
  function mappingsFor(id) {
    const p = PRESETS[id];
    return p ? p.mappings.map(m => Object.assign({}, m)) : [];
  }
  function list() { return Object.values(PRESETS).map(p => ({ id: p.id, label: p.label })); }

  const api = { PRESETS, list, mappingsFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DJMidiPresets = api;
})(typeof window !== 'undefined' ? window : globalThis);
