/* DJ Tutor lessons: plain data, so a lesson can be added or edited without touching tutor.js.

   A lesson is { id, level: 'beginner' | 'intermediate', title, summary, steps: [...] }.
   A step is { title, text, hint?, target?, done }:
     title / text  what the tutor says
     hint          optional tip shown under the text
     target        optional CSS selector inside the desk; the tutor outlines it so you can find the control
     done          the condition that completes the step (see evalCond in tutor.js)

   Conditions (all take plain objects, combine them with all / any / not):
     { type: 'loaded', deck: 'a' }                       a track is loaded on the deck
     { type: 'playing', deck: 'a', value: false }        the deck is playing (value defaults to true)
     { type: 'ctl', id: 'mixer.crossfader', op: '<', value: 0.2 }   a control's value (ops: < <= > >= == abs<)
     { type: 'moved', id: 'deck.b.tempo', by: 0.01 }     a control moved at least this far since the step began
     { type: 'tempoMatch', a: 'a', b: 'b', within: 1 }   both decks have a BPM and they differ by at most `within`
     { type: 'did', deck: 'a', act: 'sync' }             the button was used since the step began (act may be a list)
   Steps name actions, not buttons, so they still make sense when a MIDI controller or hand gestures drive the desk.

   Works in the browser (window.TutorLessons) and in Node (module.exports) so the lesson data can be tested. */
(function (global) {
  'use strict';
  const dk = d => '#deck' + d.toUpperCase();
  const knob = (d, p) => '.mix-grid .knob[data-fx="' + d + '"][data-p="' + p + '"]';
  const act = (d, a) => dk(d) + ' [data-act="' + a + '"]';

  const lessons = [
    // ---- beginner ----
    {
      id: 'first-play', level: 'beginner', title: 'Load and play a track',
      summary: 'Put a track on a deck, start it and stop it.',
      steps: [
        { title: 'Load a track on deck A', text: 'Use the track picker at the top of deck A to choose any track.', target: dk('a') + ' .trackpick', done: { type: 'loaded', deck: 'a' } },
        { title: 'Press play', text: 'Start deck A with its play button.', target: act('a', 'play'), done: { type: 'playing', deck: 'a' } },
        { title: 'Pause it again', text: 'Press play once more to pause. The waveform stops where you left off.', target: act('a', 'play'), done: { type: 'playing', deck: 'a', value: false } },
      ],
    },
    {
      id: 'cueing', level: 'beginner', title: 'Cue points',
      summary: 'Mark where a track should start, then jump back to it.',
      steps: [
        { title: 'Load a track on deck A', text: 'Pick a track if deck A is empty.', target: dk('a') + ' .trackpick', done: { type: 'loaded', deck: 'a' } },
        { title: 'Play it', text: 'Start deck A and listen for where the music really begins.', target: act('a', 'play'), done: { type: 'playing', deck: 'a' } },
        { title: 'Return to the cue point', text: 'Press Cue while playing: the track jumps back to the cue point and stops. Press it while stopped somewhere else to move the cue point there.', hint: 'Hold Cue while stopped on the cue point to preview it, and let go to jump back.', target: act('a', 'cuePoint'), done: { type: 'did', deck: 'a', act: 'cuePoint' } },
        { title: 'Save a hot cue', text: 'Click a numbered pad under the waveform to store the playhead position. Click it again any time to jump there.', target: dk('a') + ' .pads', done: { type: 'did', deck: 'a', act: ['pad', 'hotcue'] } },
      ],
    },
    {
      id: 'match-tempo', level: 'beginner', title: 'Match the tempo of two tracks',
      summary: 'Use Sync to bring two songs to the same BPM.',
      steps: [
        { title: 'Load tracks on decks A and B', text: 'Choose one track for each deck. Tracks with a close BPM are easiest.', target: '.trackpick', done: { type: 'all', all: [{ type: 'loaded', deck: 'a' }, { type: 'loaded', deck: 'b' }] } },
        { title: 'Play deck A', text: 'Deck A is the track the audience hears. Start it.', target: act('a', 'play'), done: { type: 'playing', deck: 'a' } },
        { title: 'Sync deck B to deck A', text: 'Press Sync on deck B. Its tempo is changed so the beats line up with deck A.', hint: 'Deck B stays silent until you play it, and you can hear it alone with the headphone cue.', target: act('b', 'sync'), done: { type: 'did', deck: 'b', act: 'sync' } },
        { title: 'Play deck B', text: 'Start deck B. Both decks should now run at nearly the same BPM.', target: act('b', 'play'), done: { type: 'all', all: [{ type: 'playing', deck: 'a' }, { type: 'playing', deck: 'b' }, { type: 'tempoMatch', a: 'a', b: 'b', within: 1 }] } },
      ],
    },
    {
      id: 'eq-blend', level: 'beginner', title: 'Blend with the EQ',
      summary: 'Swap the bass between two tracks so they do not clash.',
      steps: [
        { title: 'Get two tracks playing', text: 'Load a track on each deck, sync them and play both. The Match the tempo lesson shows how.', done: { type: 'all', all: [{ type: 'playing', deck: 'a' }, { type: 'playing', deck: 'b' }] } },
        { title: 'Cut the bass on deck B', text: 'Turn the Low knob on deck B all the way down. Two basslines at once sound muddy, so one deck gives up its bass.', target: knob('b', 'low'), done: { type: 'ctl', id: 'deck.b.eq.low', op: '<', value: -8 } },
        { title: 'Bring deck B in with the crossfader', text: 'Slide the crossfader to the middle so you hear both tracks.', target: '[data-role="xfader"]', done: { type: 'all', all: [{ type: 'ctl', id: 'mixer.crossfader', op: '>', value: 0.3 }, { type: 'ctl', id: 'mixer.crossfader', op: '<', value: 0.7 }] } },
        { title: 'Swap the bass', text: 'Turn deck A\'s Low down and deck B\'s Low back up. This is the heart of most blends.', hint: 'Do it on a downbeat, at the start of a bar, and it feels natural.', target: knob('a', 'low'), done: { type: 'all', all: [{ type: 'ctl', id: 'deck.a.eq.low', op: '<', value: -8 }, { type: 'ctl', id: 'deck.b.eq.low', op: '>', value: -2 }] } },
      ],
    },
    {
      id: 'crossfade', level: 'beginner', title: 'Your first transition',
      summary: 'Move from one track to the next with the crossfader.',
      steps: [
        { title: 'Play deck A alone', text: 'Put the crossfader fully to the A side and play deck A.', target: '[data-role="xfader"]', done: { type: 'all', all: [{ type: 'playing', deck: 'a' }, { type: 'ctl', id: 'mixer.crossfader', op: '<', value: 0.1 }] } },
        { title: 'Start deck B in sync', text: 'Load and sync deck B, then play it. It cannot be heard yet because the crossfader is on the A side.', target: act('b', 'play'), done: { type: 'all', all: [{ type: 'playing', deck: 'b' }, { type: 'tempoMatch', a: 'a', b: 'b', within: 1 }] } },
        { title: 'Slide the crossfader across', text: 'Move it smoothly to the B side over a few bars.', target: '[data-role="xfader"]', done: { type: 'ctl', id: 'mixer.crossfader', op: '>', value: 0.9 } },
        { title: 'Stop deck A', text: 'Deck A is out of the mix now, so pause it and load your next track.', target: act('a', 'play'), done: { type: 'playing', deck: 'a', value: false } },
      ],
    },

    // ---- intermediate ----
    {
      id: 'loops', level: 'intermediate', title: 'Loops',
      summary: 'Repeat a section to extend a track or build tension.',
      steps: [
        { title: 'Play a track on deck A', text: 'Load a track and start it.', target: act('a', 'play'), done: { type: 'all', all: [{ type: 'loaded', deck: 'a' }, { type: 'playing', deck: 'a' }] } },
        { title: 'Start a 4-beat loop', text: 'Click a beat-loop button (for example 4) just as a bar begins. The deck repeats those beats.', target: dk('a') + ' [data-act="loopBeat"]', done: { type: 'did', deck: 'a', act: ['loopBeat', 'loop.beat'] } },
        { title: 'Halve the loop', text: 'Shrink it to half its length for a tighter, more urgent feel.', target: act('a', 'loopHalve'), done: { type: 'did', deck: 'a', act: ['loopHalve', 'loop.halve'] } },
        { title: 'Double it back', text: 'Return to the longer loop.', target: act('a', 'loopDouble'), done: { type: 'did', deck: 'a', act: ['loopDouble', 'loop.double'] } },
        { title: 'Release the loop', text: 'Clear the loop to let the track run on. Release on the bar line so it lands on the beat.', target: act('a', 'loopClear'), done: { type: 'did', deck: 'a', act: ['loopClear', 'loop.clear'] } },
      ],
    },
    {
      id: 'beatmatch-ear', level: 'intermediate', title: 'Beatmatch by ear',
      summary: 'Match tempo and phase with the tempo fader and nudge, without Sync.',
      steps: [
        { title: 'Play deck A', text: 'Load a track on deck A and play it. Deck A sets the tempo.', target: act('a', 'play'), done: { type: 'playing', deck: 'a' } },
        { title: 'Load deck B and listen on headphones', text: 'Load a track on deck B and turn on its headphone cue so you can hear it without the audience.', target: act('b', 'cue'), done: { type: 'all', all: [{ type: 'loaded', deck: 'b' }, { type: 'did', deck: 'b', act: ['cue', 'pfl'] }] } },
        { title: 'Start deck B and set its tempo', text: 'Play deck B and move its tempo fader until its BPM is within 0.3 of deck A, without pressing Sync.', hint: 'If deck B drifts ahead, lower the fader slightly. If it falls behind, raise it.', target: '[data-role="rateB"]', done: { type: 'all', all: [{ type: 'playing', deck: 'b' }, { type: 'moved', id: 'deck.b.tempo', by: 0.003 }, { type: 'tempoMatch', a: 'a', b: 'b', within: 0.3 }] } },
        { title: 'Nudge the phase', text: 'The beats can match in tempo and still land apart. Tap the nudge buttons until the kicks line up.', target: act('b', 'nudge'), done: { type: 'did', deck: 'b', act: ['nudge', 'bend'] } },
      ],
    },
    {
      id: 'fx', level: 'intermediate', title: 'Using effects',
      summary: 'Add an effect for a moment to mark a change in the music.',
      steps: [
        { title: 'Play a track', text: 'Start any deck. The examples use deck A.', target: act('a', 'play'), done: { type: 'playing', deck: 'a' } },
        { title: 'Bring in the effect', text: 'Raise deck A\'s FX knob until you hear the effect. The button under the channel fader picks which effect it is.', target: knob('a', 'fx'), done: { type: 'ctl', id: 'deck.a.fx.amount', op: '>', value: 0.25 } },
        { title: 'Take it back out', text: 'Turn the FX knob back to zero. A short burst on the last bar of a phrase works better than leaving an effect on.', hint: 'Effects are a seasoning: one at a time, and on purpose.', target: knob('a', 'fx'), done: { type: 'ctl', id: 'deck.a.fx.amount', op: 'abs<', value: 0.05 } },
      ],
    },
    {
      id: 'long-blend', level: 'intermediate', title: 'A long phrase blend',
      summary: 'Bring a track in over 16 or 32 beats with EQ and volume.',
      steps: [
        { title: 'Start with deck A playing', text: 'Deck A is on air. Load deck B with a track that matches the mood and key.', done: { type: 'all', all: [{ type: 'playing', deck: 'a' }, { type: 'loaded', deck: 'b' }] } },
        { title: 'Prepare deck B', text: 'Sync deck B, pull its Low EQ down and play it with the headphone cue on, ready to enter on the next phrase.', target: act('b', 'sync'), done: { type: 'all', all: [{ type: 'playing', deck: 'b' }, { type: 'tempoMatch', a: 'a', b: 'b', within: 1 }, { type: 'ctl', id: 'deck.b.eq.low', op: '<', value: -8 }] } },
        { title: 'Raise deck B\'s channel fader', text: 'Bring deck B up gradually over a few bars until it sits next to deck A.', target: '[data-role="volB"]', done: { type: 'ctl', id: 'deck.b.vol', op: '>', value: -6 } },
        { title: 'Swap the bass on the phrase', text: 'On the next phrase boundary, cut deck A\'s bass and restore deck B\'s.', target: knob('a', 'low'), done: { type: 'all', all: [{ type: 'ctl', id: 'deck.a.eq.low', op: '<', value: -8 }, { type: 'ctl', id: 'deck.b.eq.low', op: '>', value: -2 }] } },
        { title: 'Take deck A out', text: 'Pull deck A\'s channel fader down, or stop it once deck B carries the mix.', done: { type: 'any', any: [{ type: 'playing', deck: 'a', value: false }, { type: 'ctl', id: 'deck.a.vol', op: '<', value: -30 }] } },
      ],
    },
  ];

  const api = { lessons, LEVELS: ['beginner', 'intermediate'] };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') global.TutorLessons = api;
})(typeof window !== 'undefined' ? window : globalThis);
