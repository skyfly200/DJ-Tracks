# Hand testing log

This file records hand tests of the app and the tests that still need a person at the DJ PC. Add a new dated section for each
round. The UI/UX ideas from these rounds are in [the roadmap](../ROADMAP.md#uiux-ideas-catalog-not-built).

## Round 1: 2026-12-10, cloud machine (branch `dj-library` at 8c1ee00)

### How it was tested

- A real browser could not run on the cloud machine. Its network rules block the browser downloads (Playwright) and
  cdn.jsdelivr.net, which serves Vue, Vuetify and Chart.js. So the dashboard pages did not render.
- A sample library was made instead: 10 generated MP3s (click tracks at known BPMs, one with unicode, `&` and brackets in
  the name, one with no analysis) and the analysis JSON files that `export_music_data.py` reads. The real
  `export_music_data.py` built `music_data.js` and `tracks_data/` from them.
- `dashboard_server.py` ran on Linux on port 8799, with stand-in `tasklist` and `taskkill` commands.
- The standalone DJ Desk (`dj_desk.html`) needs no CDN, so it was loaded in jsdom (a simulated browser) with stand-in Web
  Audio, canvas and media playback. The buttons were clicked as a user would click them. jsdom has no layout, sound or real
  audio, so this checks the wiring, not how the desk looks or sounds.

### Automated tests

| Suite | Result |
| --- | --- |
| `npm test` (Node, `tests/` and `code/app/tests/`) | 188 pass, 0 fail |
| `electron/test/backend.test.js` | 7 pass, 0 fail |
| `test_analyze_art.py` | 13 pass |
| `test_analyze_lyrics.py`, `test_analyze_metadata.py`, `test_recordings.py` | pass |
| `test_icecast_source.py` | 9 pass |
| `test_separate_stems.py` | not run: needs `torch` |

### Server, with the sample library

| Check | Result |
| --- | --- |
| `export_music_data.py` on the sample library | Pass: 10 tracks, 9 analysed, `tracks_data/<no>.json` written |
| `music_dashboard.html`, `dj_desk.html`, `music_data.js`, `lyrics_data.js`, `tracks_data/1.json` | Pass: 200 |
| `/api/jobs`, `/api/cache`, `/api/stems`, `/api/record-settings`, `/api/stem-settings` | Pass: 200, valid JSON |
| `/api/detail` for a track | Pass: 480 columns of energy and spectrum |
| `/api/detail` and `/api/stems` with a missing or `../` file name | Pass: 404 "track not found" |
| MP3 range requests (`bytes=1000-1999`, open end, past the end) | Pass: 206 with the right `Content-Range`; 416 past the end |
| File names with unicode, `&` and brackets | Pass: 200 |
| `/../` path traversal to `/etc/passwd` | Pass: 404 |
| Start the `export` job from `/api/start` | Pass: job finishes, exit 0, shown in `/api/jobs` |
| Unknown job name | Pass: 404 "unknown job" |
| **Folder next to the library whose name starts with `DJ Tracks`** | **Fail**, see F1 |
| **POST from another web site** | **Fail**, see F2 (already roadmap item 5) |

### DJ Desk, clicked through in jsdom

Pass:

- The track picker lists all 10 tracks and "Nothing loaded". Names with unicode and `&` show correctly.
- Choose a track on deck A: name, "family · style · key · Camelot · mixes with" line, 122.0 BPM, 0:00 / 0:40, 4 hot-cue
  pads. The audio URL is the encoded file name. The waveform data (`tracks_data/<no>.json`) is fetched.
- Play: time moves and the button shows the playing state. CUE while playing stops the deck.
- Hot cue 1 sets (pad marked "set"). 4-beat loop turns Loop on; ½ and Clr work; Clr turns Loop off.
- +1 BPM: 122.0 to 123.0, and the shift readout shows "+0.8% · +1.0 BPM". Key lock toggles.
- Auto on deck B loads House Two and explains why ("90% · 8B relative key · 124 BPM (0.8% off) · energy holds").
- Sync on deck B matches deck A (123.0).
- Random on deck C loads a track that is not already on a deck.
- The track with no analysis loads on deck D (BPM `--.-`). Sync, loop and +1 BPM on it do nothing and cause no errors.
- No script errors from page load to the last step.

Fail:

- **F3**, see below.

Could not test in jsdom (needs a real browser):

- Keyboard shortcuts (they check that the desk is visible, and jsdom has no layout). `dj_keys.test.js` passes.
- The Settings dialog (jsdom has no `showModal`).
- How anything looks: waveform drawing, the 4-deck layout, the jog wheel, colours.

### Failures

**F1. A folder next to the library can be read through the server.**
`serve_file` checks `full.startswith(LIB)`. A sibling folder whose name starts with the same text passes the check.
Steps: make `E:\DJ Library\DJ Tracks old\private.txt`, then open
`http://127.0.0.1:8765/%2e%2e/DJ%20Tracks%20old/private.txt`. Expected 404. Got 200 and the file. The same is true for a
folder next to `code/app` whose name starts with `app`. The server listens on 127.0.0.1 only, so the risk is low. A fix is to
compare with `LIB + os.sep` (or use `os.path.commonpath`).

**F2. Any web site open in the browser can start jobs and change settings.**
The POST endpoints take their values from the query string and do not check `Origin`. Steps: send
`POST /api/record-settings?dir=/tmp/x` with `Origin: https://evil.example`. Expected a refusal. Got 200, and the recording
folder changed. A page could do the same with a plain form post or `fetch(..., {mode: 'no-cors'})` and start downloads,
clear caches, change the art settings or start every job. This is roadmap item 5.

**F3. Play from the library replaces deck A while both decks play.**
Steps: load tracks on decks A and B and play both. In the dashboard, press Play on another track (any page). Expected: the
new track goes to a stopped deck, or the app asks. Got: deck A changes to the new track while it plays (`window.djPlay`
falls back to the first visible deck). In a live set this cuts the track that is on air.

## Needs the DJ PC

These need the real library, sound output, a controller or the Windows server. Write Pass, Fail (with steps) or Skip next to
each.

Dashboard pages (they did not render on the cloud machine):

- [ ] Each page opens with no console errors: Overview, Tracks, Genres, Graphs, Playlists, Song, Library map, Next track,
      Lyrics search, Analyze/Import. Try the deep links `?tab=genres`, `?track=<number>` and `?q=<words>`.
- [ ] Genres: pick a family and a style, check the radar, edit a track's tags, Export edits, run `apply_genre_edits.py`.
- [ ] Song page: add the song to a playlist. Playlists page: move a track up and down, remove it, delete a playlist.
- [ ] Graphs: make a custom graph, pin it, reload the page, remove it.
- [ ] Library map: 2-D and 3-D views, click a point to open the song.
- [ ] Lyrics search returns matches and opens the song.
- [ ] The floating "Reload to update" button appears after an export finishes. Note what happens to loaded decks.
- [ ] Narrow window (under 960 px) and a laptop screen: nothing overlaps, the desk still fits.

DJ Desk (sound and feel):

- [ ] Scratch wheel: sound while dragging, forward and back, and playback carries on at the release.
- [ ] Sync master (crown): the other decks follow it; click again to go back to automatic. Auto beat match stays locked
      for a full track.
- [ ] Hot cues: set, jump, right-click to clear, with Snap on and off.
- [ ] Loops: In/Out, 1/2/4/8 beats, ½ and ×2 while playing; no click at the loop point.
- [ ] Crossfader, EQ kills and FX on the main output. Headphone cue (PFL) on the monitor output, on a second sound card.
- [ ] Stems: Separate, then mute each stem while playing (GPU run).
- [ ] 4-deck mode: decks C and D sync, load and cue like A and B.
- [ ] Record the mix: the file plays back and has the right length. Go live (Icecast) to a test server.
- [ ] rekordbox import: USB stick and XML. The beat grid and cues come across.
- [ ] Keyboard shortcuts from the Settings keys list, and remapping one.
- [ ] MIDI: map a control with learn, then the nanoKONTROL Studio preset (being built in another branch).
- [ ] Leap Motion gestures and the "Learn to DJ" tutor lessons and drills.

Pipeline:

- [ ] Run all analysis end to end with the download step on, on a few new tracks.
- [ ] Stop a running job and Run all; the next run starts cleanly.
- [ ] The Electron app opens and plays a track.
