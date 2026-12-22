# Playback stability

The DJ Desk has tools to prevent audio stutter. Use **Settings > Playback > Playback mode**.

| Mode | Audio buffer | Scope and spectrum | Fine waveform |
|---|---|---|---|
| Low latency | smallest (`interactive`) | 60 fps | yes |
| Balanced (default) | medium (`balanced`) | 30 fps | yes |
| Safe | largest (`playback`) | off | no (uses the precomputed peaks) |

A bigger buffer adds a small delay to scratching and cue response. A change of mode applies after you reload the page or restart the app.

## What the desk does to prevent stutter

- **Envelope in a worker.** The fine waveform is built in `envelope_worker.js`, not on the main thread. Jobs run one at a time, when the browser is idle.
- **One download.** A track file is fetched once and kept in memory (up to about 256 MB). The waveform uses it, and so does playback when you load the track again.
- **Preload.** While a deck plays, the desk finds the track that Autofill would pick and loads its file and waveform in the background. When you load that track, it plays from memory. `window.djPreload(file)` does the same for any list.
- **Less drawing.** Hidden decks do not draw. A deck at rest redraws only when something changes (or twice a second). Meters and scope follow the mode's frame rate and stop when the window is hidden.

## Not built

- Stems decoded into memory on a shared clock: about 1.4 GB for a 5-minute track. This is too much for a 2 GB machine.
- An AudioWorklet player: this replaces the media elements and loses key lock. Do it only if the steps above are not enough.
