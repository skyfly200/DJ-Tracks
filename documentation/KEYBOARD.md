# DJ Desk keyboard shortcuts

Keys are physical positions (`KeyboardEvent.code`), so they work on any keyboard layout. A key's **row is the action, its column is the deck**: the first key of a row is deck A, then B, C, D. Hold **Shift** for the second layer on the same keys. Only plain keys and Shift+key are used, so browser and Electron shortcuts (Ctrl/Cmd/Alt combinations, F-keys, Tab, Esc, Space) are untouched.

| Action | A | B | C | D |
|---|---|---|---|---|
| Play / pause | 1 | 2 | 3 | 4 |
| Cue (hold to preview) | Q | W | E | R |
| Sync tempo | A | S | D | F |
| Headphone cue (PFL) | Z | X | C | V |
| Hot cue 1 | 5 | 6 | 7 | 8 |
| Hot cue 2 | T | Y | U | I |
| Hot cue 3 | G | H | J | K |
| Hot cue 4 | B | N | M | , |
| Auto beat match | Shift+1 | Shift+2 | Shift+3 | Shift+4 |
| Stems on / off | Shift+Q | Shift+W | Shift+E | Shift+R |
| Sync master | Shift+A | Shift+S | Shift+D | Shift+F |
| Key lock | Shift+Z | Shift+X | Shift+C | Shift+V |
| Loop on / off | Shift+5 | Shift+6 | Shift+7 | Shift+8 |
| Loop in | Shift+T | Shift+Y | Shift+U | Shift+I |
| Loop out | Shift+G | Shift+H | Shift+J | Shift+K |
| Loop clear | Shift+B | Shift+N | Shift+M | Shift+, |

Whole desk: `[` / `]` crossfader toward A / B, `\` crossfader to center, `-` / `=` master volume down / up 1 dB, `` ` `` record on/off, `'` MIDI and mapping panel, `;` Settings, `Shift+/` this list (opens Settings).

Decks C and D are ignored while the desk shows two decks. Each shortcut is added to its button's tooltip.

**Changing them:** Settings > Keyboard shortcuts. Click a key, press the new one (Backspace removes it, Esc cancels). A key already in use is refused. Shortcuts can be switched off there too; settings are kept in the browser (`djKeys`) and "Reset to defaults" restores them.

**MIDI, Leap and the mapping panel:** shortcuts press the same controls MIDI and Leap drive, so they never conflict with those sources. A key the user has mapped in the MIDI/mapping panel wins over a default, and shortcuts pause while "Learn" is waiting for an input.

Code: `code/app/dj_keys.js`, tests `code/app/tests/dj_keys.test.js`.
