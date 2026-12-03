/* DJ Tutor lessons: plain data, so a lesson can be added or edited without touching tutor.js.

   A lesson is { id, level: 'beginner' | 'intermediate' | 'advanced', title, summary, steps: [...] }.
   A step is { title, text, hint?, target?, done }:
     title / text  what the tutor says
     hint          optional tip shown under the text
     target        optional CSS selector inside the desk; the tutor outlines it so you can find the control
     done          the condition that completes the step (see evalCond in tutor.js)
     manual        true on a step with no `done`: the learner presses Next when they have tried it

   Conditions (all take plain objects, combine them with all / any / not):
     { type: 'loaded', deck: 'a' }                       a track is loaded on the deck
     { type: 'playing', deck: 'a', value: false }        the deck is playing (value defaults to true)
     { type: 'ctl', id: 'mixer.crossfader', op: '<', value: 0.2 }   a control's value (ops: < <= > >= == abs<)
     { type: 'moved', id: 'deck.b.tempo', by: 0.01 }     a control moved at least this far since the step began
     { type: 'tempoMatch', a: 'a', b: 'b', within: 1 }   both decks have a BPM and they differ by at most `within`
     { type: 'visible', deck: 'c' }                      the deck is shown (decks C and D appear in 4-deck mode)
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
      id: 'headphone-cue', level: 'beginner', title: 'Preview in headphones',
      summary: 'Cue a deck to your headphones before the room hears it.',
      steps: [
        { title: 'Load a track on deck A', text: 'Choose a track from deck A\'s track menu.', target: dk('a') + ' .trackpick', done: { type: 'loaded', deck: 'a' } },
        { title: 'Turn on the headphone cue', text: 'Press the headphone button on deck A. It sends only this deck to your monitor output.', target: act('a', 'cue'), done: { type: 'ctl', id: 'deck.a.pfl', op: '==', value: 1 } },
        { title: 'Set the headphone volume', text: 'Turn the headphone volume knob in the mixer until the level is comfortable.', target: '.mix-grid .knob[data-p="monitor"]', done: { type: 'moved', id: 'mixer.monitor', by: 0.02 } },
        { title: 'Blend cue and master', text: 'Turn the cue/master mix knob. Left is the cued deck only, right is the main mix.', target: '.mix-grid .knob[data-p="cueMix"]', done: { type: 'moved', id: 'mixer.cueMix', by: 0.05 } },
        { title: 'Turn the cue off again', text: 'Press the headphone button once more when you are done previewing.', target: act('a', 'cue'), done: { type: 'ctl', id: 'deck.a.pfl', op: '==', value: 0 } },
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
      id: 'hot-cues', level: 'intermediate', title: 'Set hot cues',
      summary: 'Mark spots in a track that you can jump straight back to.',
      steps: [
        { title: 'Play a track on deck A', text: 'Load a track on deck A and press play.', target: act('a', 'play'), done: { type: 'all', all: [{ type: 'loaded', deck: 'a' }, { type: 'playing', deck: 'a' }] } },
        { title: 'Set a hot cue', text: 'Press an empty pad under the waveform. It stores the playhead position.', hint: 'Right-click a set pad to clear it. Snap makes cues land on the beat.', target: dk('a') + ' .pads', done: { type: 'did', deck: 'a', act: ['pad', 'hotcue'] } },
        { title: 'Set a second hot cue', text: 'Wait for the next section of the track, then press another empty pad.', target: dk('a') + ' .pads', done: { type: 'did', deck: 'a', act: ['pad', 'hotcue'] } },
        { title: 'Jump to a cue', text: 'Press a pad that is already set. The track jumps straight there. Press Next when you have tried it.', target: dk('a') + ' .pads', manual: true },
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

    // ---- advanced ----
    {
      id: 'bass-kill', level: 'advanced', title: 'Bass swap with the kill switch',
      summary: 'Swap basslines cleanly by killing the low band instead of turning the knob.',
      steps: [
        { title: 'Get two synced tracks playing', text: 'Both decks playing at the same tempo. Use Sync on deck B if you need to.', target: act('b', 'sync'), done: { type: 'all', all: [{ type: 'playing', deck: 'a' }, { type: 'playing', deck: 'b' }, { type: 'tempoMatch', a: 'a', b: 'b', within: 1 }] } },
        { title: 'Kill deck B\'s bass', text: 'Right-click the Low knob on deck B. The whole low band goes silent at once, and the knob shows it is killed.', hint: 'A kill is faster and cleaner than turning the knob, and it brings the band back at exactly the level you left it.', target: knob('b', 'low'), done: { type: 'ctl', id: 'deck.b.eq.low.kill', op: '==', value: 1 } },
        { title: 'Blend deck B in', text: 'Move the crossfader to the middle so both tracks play, with deck B carrying no bass.', target: '[data-role="xfader"]', done: { type: 'all', all: [{ type: 'ctl', id: 'mixer.crossfader', op: '>', value: 0.3 }, { type: 'ctl', id: 'mixer.crossfader', op: '<', value: 0.7 }] } },
        { title: 'Swap on the downbeat', text: 'On the first beat of a bar, kill deck A\'s Low and release deck B\'s kill at the same moment.', target: knob('a', 'low'), done: { type: 'all', all: [{ type: 'ctl', id: 'deck.a.eq.low.kill', op: '==', value: 1 }, { type: 'ctl', id: 'deck.b.eq.low.kill', op: '==', value: 0 }] } },
        { title: 'Finish the move', text: 'Slide the crossfader to the B side. Deck A has already lost its bass, so it fades out without a clash.', target: '[data-role="xfader"]', done: { type: 'ctl', id: 'mixer.crossfader', op: '>', value: 0.9 } },
      ],
    },
    {
      id: 'key-lock', level: 'advanced', title: 'Tempo, pitch and key lock',
      summary: 'Know when to let the pitch follow the tempo, and when to hold the key.',
      steps: [
        { title: 'Play a track on deck A', text: 'Load a track and start it. Key lock is on, so the key stays put when the tempo changes.', target: act('a', 'play'), done: { type: 'all', all: [{ type: 'loaded', deck: 'a' }, { type: 'playing', deck: 'a' }] } },
        { title: 'Turn key lock off', text: 'Press Key on deck A so it is no longer lit. Now the pitch follows the tempo like a record on a turntable.', target: act('a', 'keylock'), done: { type: 'ctl', id: 'deck.a.keylock', op: '==', value: 0 } },
        { title: 'Push the tempo and listen', text: 'Move deck A\'s tempo fader a good way up or down and hear the pitch change with it.', hint: 'Small moves sound natural. Big moves are an effect.', target: '[data-role="rateA"]', done: { type: 'moved', id: 'deck.a.tempo', by: 0.25 } },
        { title: 'Turn key lock back on', text: 'Press Key again. Tempo changes now leave the key alone, which is what you want when blending songs in different keys.', target: act('a', 'keylock'), done: { type: 'ctl', id: 'deck.a.keylock', op: '==', value: 1 } },
        { title: 'Widen the tempo range', text: 'Click the range button above the tempo fader to cycle ±8%, ±16% and ±50%. A wider range reaches faster or slower tracks but gives you less fine control.', target: act('a', 'tempoRange'), done: { type: 'did', deck: 'a', act: 'tempoRange' } },
      ],
    },
    {
      id: 'cue-drop', level: 'advanced', title: 'Drop in on a hot cue',
      summary: 'Bring a track in exactly on the beat from a stored cue.',
      steps: [
        { title: 'Play deck A', text: 'Deck A is the track on air. Load deck B with the next track.', target: act('a', 'play'), done: { type: 'all', all: [{ type: 'playing', deck: 'a' }, { type: 'loaded', deck: 'b' }] } },
        { title: 'Store a cue on deck B', text: 'Find the first beat of deck B\'s intro, stop there and click a numbered pad to store a hot cue.', hint: 'Turn on Snap (Beat or Bar) under the waveform and the cue lands exactly on the grid.', target: dk('b') + ' .pads', done: { type: 'did', deck: 'b', act: ['pad', 'hotcue'] } },
        { title: 'Match the tempo', text: 'Press Sync on deck B so its beats follow deck A.', target: act('b', 'sync'), done: { type: 'did', deck: 'b', act: 'sync' } },
        { title: 'Check it in the headphones', text: 'Turn on the headphone cue for deck B and listen to the cue against deck A.', target: act('b', 'cue'), done: { type: 'did', deck: 'b', act: ['cue', 'pfl'] } },
        { title: 'Drop it on the downbeat', text: 'Press the pad when deck A reaches the start of a phrase. Deck B starts from the cue, in time.', target: dk('b') + ' .pads', done: { type: 'all', all: [{ type: 'did', deck: 'b', act: ['pad', 'hotcue'] }, { type: 'playing', deck: 'b' }] } },
        { title: 'Bring it across', text: 'Slide the crossfader to the B side.', target: '[data-role="xfader"]', done: { type: 'ctl', id: 'mixer.crossfader', op: '>', value: 0.8 } },
      ],
    },
    {
      id: 'loop-outro', level: 'advanced', title: 'Loop and effect outro',
      summary: 'Hold a track in a loop with an effect while the next one takes over.',
      steps: [
        { title: 'Play deck A', text: 'Load a track and play it. Have a second track ready on deck B.', target: act('a', 'play'), done: { type: 'all', all: [{ type: 'playing', deck: 'a' }, { type: 'loaded', deck: 'b' }] } },
        { title: 'Catch a short loop', text: 'On the start of a bar, click a small beat loop (1 or 2) on deck A.', target: dk('a') + ' [data-act="loopBeat"]', done: { type: 'did', deck: 'a', act: ['loopBeat', 'loop.beat'] } },
        { title: 'Add the effect', text: 'Raise deck A\'s FX knob while the loop repeats. The loop plus an effect sounds like the track is winding down.', target: knob('a', 'fx'), done: { type: 'ctl', id: 'deck.a.fx.amount', op: '>', value: 0.4 } },
        { title: 'Start deck B underneath', text: 'Sync and play deck B, and slide the crossfader across to it.', target: '[data-role="xfader"]', done: { type: 'all', all: [{ type: 'playing', deck: 'b' }, { type: 'ctl', id: 'mixer.crossfader', op: '>', value: 0.9 }] } },
        { title: 'Clean up', text: 'Clear the loop and turn the effect off on deck A, then pause it. Deck B now carries the room.', target: act('a', 'loopClear'), done: { type: 'all', all: [{ type: 'did', deck: 'a', act: ['loopClear', 'loop.clear'] }, { type: 'ctl', id: 'deck.a.fx.amount', op: 'abs<', value: 0.05 }] } },
      ],
    },
    {
      id: 'four-decks', level: 'advanced', title: 'Working four decks',
      summary: 'Layer a third and fourth track over a two-deck mix.',
      steps: [
        { title: 'Switch to four decks', text: 'Open Settings (the gear) and choose 4 decks (A, B, C, D) in the deck count.', done: { type: 'all', all: [{ type: 'visible', deck: 'c' }, { type: 'visible', deck: 'd' }] } },
        { title: 'Load all four decks', text: 'Put a track on each deck. A and B are your main pair, C and D are for loops, vocals or tools.', done: { type: 'all', all: ['a', 'b', 'c', 'd'].map(d => ({ type: 'loaded', deck: d })) } },
        { title: 'Play all four', text: 'Start every deck. Keep the extra decks quiet with their channel faders and EQ so they do not fight the main pair.', done: { type: 'all', all: ['a', 'b', 'c', 'd'].map(d => ({ type: 'playing', deck: d })) } },
        { title: 'Pull deck C and D down', text: 'Lower the channel faders of decks C and D, or stop them, to get back to a clean two-deck mix.', done: { type: 'all', all: ['c', 'd'].map(d => ({ type: 'any', any: [{ type: 'playing', deck: d, value: false }, { type: 'ctl', id: 'deck.' + d + '.vol', op: '<', value: -30 }] })) } },
      ],
    },
    {
      id: 'stem-remix', level: 'advanced', title: 'Remix live with stems',
      summary: 'Mute parts of a song (vocals, drums, bass) to build your own transitions.',
      steps: [
        { title: 'Load a track with stems', text: 'Load a track on deck A that has stems ready (separate them first with the Stems button, which can take a few minutes) and play it.', target: act('a', 'stems'), done: { type: 'all', all: [{ type: 'loaded', deck: 'a' }, { type: 'playing', deck: 'a' }] } },
        { title: 'Switch the stems on', text: 'Press Stems on deck A. The four parts now play separately and can be muted one at a time.', target: act('a', 'stems'), done: { type: 'did', deck: 'a', act: 'stems' } },
        { title: 'Mute the vocals', text: 'Click Vocals to mute it. The result is an instrumental you can lay under another track\'s vocals.', target: dk('a') + ' [data-stem="vocals"]', done: { type: 'did', deck: 'a', act: 'stem.vocals' } },
        { title: 'Drop the drums', text: 'Click Drums to mute them for a breakdown, then click it again on a downbeat to bring the beat back with impact.', target: dk('a') + ' [data-stem="drums"]', done: { type: 'did', deck: 'a', act: 'stem.drums' } },
      ],
    },
  ];

  const api = { lessons, LEVELS: ['beginner', 'intermediate', 'advanced'] };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') global.TutorLessons = api;
})(typeof window !== 'undefined' ? window : globalThis);
