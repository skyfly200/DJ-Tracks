# Leap Motion gesture control

The DJ Desk can be played with your hands through a Leap Motion / Ultraleap controller.
A small **Leap** panel sits in the bottom-right corner of the desk (and of the dashboard's built-in desk).
Click its header to open it, then press **Gestures off** to turn gestures on. The setting is remembered.

## Setup

The browser reads hand tracking from the tracking service's local WebSocket, `ws://127.0.0.1:6437/v6.json`.

- **Leap Motion service v2 to v4 (Orion):** works as installed. Make sure "Allow Web Apps" is on in the Leap control panel.
- **Ultraleap Gemini (v5 and later):** the service no longer serves WebSocket by itself. Run Ultraleap's open source
  `UltraleapTrackingWebSocket` bridge alongside it; it speaks the same protocol on the same port.

If your bridge uses another address, change it under **Service address** in the panel.
The status dot is green while hands are tracked, amber while connected with no hands, and pink when no service is found (it retries every 3 seconds).

## Default gestures

Each hand controls one deck: left hand → deck A, right hand → deck B (change this under **Hands**, e.g. to C/D in 4-deck mode).

| Gesture | How | Default action |
|---|---|---|
| Pinch + move up/down | Touch thumb and index, raise or lower your hand | Channel volume |
| Pinch + move left/right | Same, but move sideways | EQ low |
| Fist + twist | Make a fist and turn your wrist like a knob (clockwise = up) | FX amount |
| Quick fist | Close and open your hand within ~0.7 s, without twisting | Play / pause |
| Swipe left / right | Fast flick of an open hand | Nudge back / forward |
| Swipe down / up | Fast flick down / up | Loop 4 beats / clear loop |
| Both hands pinch + move sideways | Pinch with both hands and move them together | Crossfader |

Design notes:

- **Nothing jumps.** Faders and knobs only move while you pinch or hold a fist, and they move relative to where they are,
  so a hand entering the sensor never snaps a control to a new value. Let go to release the control.
- A pinch locks to vertical or horizontal after ~12 mm of travel, so lifting a fader doesn't wobble the EQ.
- Releasing a pinch or fist briefly ignores swipes, so letting go is never read as a flick.
- A pinch made with both hands takes over from the single-hand pinches.

## Changing the mapping

Every gesture has a dropdown in the panel's **Gestures** section: volume, EQ low/mid/high, FX amount, tempo, crossfader,
master, play, cue, sync, loops and nudges. Continuous gestures (pinch, twist) list faders and knobs; quick gestures
(fist, swipes) list buttons. **Feel** sets overall sensitivity, how fast a swipe must be, and the twist direction.
Everything is saved in the browser (`localStorage` key `djLeapConfig`). **Reset to defaults** restores the table above.

If the shared control layer (`window.DJControls`, used for MIDI) is loaded, gestures drive it with its control IDs.
Set a gesture to **— nothing —** and it is passed to `DJControls.input('leap:<left|right|both>.<gesture>', …)` instead,
so it can be bound from the MIDI mapping panel like any controller input.

## Code

- `leap_gestures.js` recognizes gestures from tracking frames. It has no DOM or network code; tests: `node --test code/app/tests/*.test.js`.
- `leap_control.js` connects to the service, maps gestures to desk controls, and draws the panel.
  `window.DJLeap.feed(frame)` injects a frame by hand, useful for testing without a controller.
