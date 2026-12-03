# DJ tutor (stage 1: guided lessons)

Press **Tutor** at the bottom of the DJ Desk (next to the Leap Motion panel) to open a lesson list. Pick a lesson and the panel shows one step
at a time. The tutor watches the desk and ticks each step off when you have done it, then moves on. A ring marks the control to use. Drag the
panel by its title if it covers something. Finished lessons are remembered in the browser (`djTutorProgress`).

The tutor only reads the desk. It never presses a control, moves a fader or loads a track. It reads `window.djDecks()` and
`DJControls.get()`, plus the loop button and hot-cue pads from the page.

## Lessons are data

`code/app/tutor_lessons.json`. A step has `id`, `title`, `text`, optional `hint`, `target` (CSS selector to ring), `done` (condition) and
`hold` (ms the condition must stay true). A step with no `done` waits for Next. Conditions are documented at the top of `tutor.js`;
paths come from `buildState()` (`decks.a.playing`, `decks.b.eq.low`, `mixer.crossfader`, `derived.bpmDiff`, ...). `decks.*.x` means any deck.
`rose` / `changed` compare with the value when the step began. The tests check that every path in the shipped lessons exists.

Not in stage 1: scoring your mixes (stage 2) and library-aware coaching (stage 3).
