# DJ Tutor

The tutor is on the dashboard: open **Learn to DJ** at the bottom of the left menu, from any tab, or press the **Learn** button at the bottom left of the DJ Desk. Both open the same panel and keep the same progress. The panel opens inside the desk strip at the top of the dashboard, and that desk is the one the lessons read. Each lesson is a short list of steps. The tutor
outlines the control to use and moves on by itself when it sees you have done the step. It only reads the desk, so it never
changes the audio.

- **Levels:** Beginner (load and play, cue points, headphone preview, matching tempo, EQ blend, first transition), Intermediate (loops, hot cues,
  beatmatching by ear, effects, a long phrase blend) and Advanced (bass swap with the kill switch, tempo and key lock,
  dropping in on a hot cue, a loop and effect outro, working four decks, remixing with stems). The level and the lessons you finished are kept in this browser
  (`djTutorLevel`, `djTutorProgress`).
- **Panel:** Back, Skip and All lessons are always there. The arrows button moves the panel to the other side of the desk, and Esc closes it.
- **Works with a controller:** steps are checked against deck state and the control registry, so MIDI and Leap Motion input
  count as well as clicks.

## Adding or editing a lesson

Lessons are data in `code/app/tutor_lessons.js`. A step has a `title`, `text`, an optional `hint` and `target` (a CSS selector to
outline), and a `done` condition. The conditions are documented at the top of that file (`loaded`, `playing`, `ctl`, `moved`,
`tempoMatch`, `visible`, `did`, combined with `all` / `any` / `not`). A step with `manual: true` and no `done` waits for the Next button. `code/app/tests/tutor.test.js` checks every lesson for unknown
condition types, bad control ids and duplicate ids. Control ids are the ones in `registerControls` in `dj_engine.js`
(for example `deck.b.eq.low`, `mixer.crossfader`).

## How it works

`tutor.js` takes a snapshot of the decks (`window.djDecks()`) and of the controls a lesson reads every 250 ms, and evaluates the
current step's condition. Button presses are not visible in a snapshot, so clicks on `[data-act]` buttons and pads, and
`DJControls` change events, are recorded as "did" events for the current step.

## Not built yet

Scoring your own mixing (beat phase, tempo drift, transition length), library-aware suggestions, and reviewing a recorded
set. These are stages 2 and 3 of the tutor plan.
