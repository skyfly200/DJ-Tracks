# Mixing drills

Short, scored practice exercises on the DJ Desk. Press **Drills** (bottom centre of the desk), pick one, and do the move. When it ends you see a 0-100 score and what cost you points.

The drills only **read** the desk. They never press a control, move a fader or touch the audio. Best scores are kept in this browser (`localStorage`, key `djDrillBest`) and go nowhere else.

| Drill | What to do | How it is scored |
|---|---|---|
| Match the tempo | Play two decks and bring their BPMs together with the tempo fader. 20 s, the last 10 s count. | Average closeness of the two BPMs (full marks within 0.1 BPM, zero at 1.5). |
| Line up the beats | Play two decks at one tempo and nudge until the kicks land together. 25 s, last 10 s count. | Average beat offset in ms (full marks within 15 ms, zero at 120 ms). Needs beat grids. |
| Crossfade on the beat | Park the crossfader on one side, then slide it fully across so it arrives on a beat. | 70% landing error against the nearest beat (full marks within 30 ms), 30% for a move with no backward wobble. |
| Loop in time | Set a loop with Loop in / Loop out (Quantize off for a real test). | Half for the start sitting on a beat, half for a whole-beat length (1/4 to 32 beats). |
| Cue on the bar line | Drop a hot cue pad (or the cue point) on the first beat of a bar. | Distance to the nearest bar line (full marks within 25 ms, zero at one beat). Needs a beat grid. |

Beat 0 of a track's grid counts as beat 1 of a bar, the same assumption `beat_match.js` makes.

## Code

- `code/app/drills.js` is the drill logic and the panel. The scoring is pure and runs in Node (`code/app/tests/drills.test.js`). `drills.css` styles the panel.
- `window.djDrillState()` in `dj_engine.js` is the one engine addition. It returns, per deck, the beat grid, cue pads, cue point and loop, read only.
- Each drill's `create()` returns a runner with `feed(state, timeMs)`, which returns `{ phase: 'blocked' | 'live' | 'done', message, readout, result }`. To add a drill, add an object to `DRILLS`.

## Using them from the tutor

The drills do not depend on the tutor, so they work with whichever tutor lands. `window.DJDrills.open('tempo')` opens the panel straight onto a drill (ids: `tempo`, `align`, `crossfader`, `loop`, `cue`), and `DJDrills.list()` returns each drill's title and best score. A tutor lesson can end with a button that calls `open`.
