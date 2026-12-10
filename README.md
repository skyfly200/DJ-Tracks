# DJ Library

A local tool for a personal DJ music library: audio analysis (BPM, key, loudness, tonal balance,
instruments, beats, waveforms), genre and subgenre tagging, similar-track search, a library dashboard,
and a browser DJ Desk with on-demand stem separation.

Music files and generated data stay on your machine. They are not in this repo.

## Dependencies

Python 3.10 or newer. Install with:

```
pip install -r requirements.txt
```

`requirements.txt` is not version-pinned yet. Some packages are heavy: TensorFlow (YAMNet instrument
tagging) and Demucs (stem separation, which also pulls in PyTorch).

Optional:
- `OPENROUTER_API_KEY` (and optionally `OPENROUTER_MODEL`) enables the LLM classifier in `tag_subgenres.py`.
  Without it, the rule-based classifier is used.
- Network access to musicbrainz.org is needed by `analyze_metadata.py`.

## Library location

All scripts read the library folder from `dj_config.py`. Its default is `E:\DJ Library\DJ Tracks`.
To use another folder, set the environment variable before running a script:

```
# Windows (PowerShell)
$env:DJ_LIBRARY_DIR = "D:\Music\DJ Tracks"

# macOS / Linux
export DJ_LIBRARY_DIR="/Users/me/Music/DJ Tracks"
```

The library folder must contain the MP3/M4A files, plus `subgenre_sample.csv` (see below).

## Run order

The order below is taken from each script's docstring. It has not been run end to end yet.

1. `analyze_tracks.py`: basic analysis (BPM, key, loudness) into `analysis.json`
2. `fix_bpm.py`: fold BPM into each genre's window
3. `analyze_advanced.py`: tonal balance and structure
4. `analyze_waveform.py` and `analyze_beats.py`: waveform and beat grid for the player
5. `analyze_instruments.py`: YAMNet instrument and vocal tags
6. `analyze_metadata.py`: MusicBrainz release data
7. `tag_subgenres.py`: label new files and write the genre tag
8. `track_metadata.py --write`: build `track_metadata.json` and write ID3 tags
9. `similar.py`: nearest-neighbour song lists
10. `export_music_data.py`: merge everything into `music_data.js` for the dashboard
11. `dashboard_server.py`: serve the dashboard at http://127.0.0.1:8765/music_dashboard.html

`apply_genre_edits.py genre_edits.json` applies genre edits exported from the dashboard.

Most steps are resumable and accept `--limit N` for a test run.

## Files

- `subgenre_sample.csv` is the track list the scripts work from.
- `subgenre_rules.json` holds the artist rules and title overrides for genre tagging.
- `dj_desk.html`, `dj_desk_markup.html`, `dj_desk.css`, `dj_engine.js`: the DJ Desk.
- `music_dashboard.html`: the library dashboard.
- Generated outputs (`analysis*.json`, `similar_songs.json`, `music_data.js`, `stems/`, and similar) are
  gitignored. Regenerate them with the scripts.

## Known gaps

- The download job has no command configured (`jobs_config.json`).
- The server's job-status check uses `tasklist`, so it only works on Windows.
- `wave_worker.js` is not referenced by anything.

## MIDI controller (Korg nanoKONTROL Studio)

`dj_midi.js` maps the controller to the DJ Desk through the Web MIDI API. It works in Chrome or Edge,
on the desk page or the dashboard. The layout is in `midi/korg_nanokontrol_studio.json`.

- Faders 1–4: channel volume and tempo for the left and right decks. Fader 5: crossfader. Fader 9: master.
- Knobs 1–8: EQ (high, mid, low) and FX amount for each deck. Knob 9: cue (monitor) level.
- S1–S4: cue and sync. M1–M8: hot cues 1–4 for each deck. R1–R8: loop in, loop out, 4-beat loop, clear.
- PLAY and STOP toggle play on the left and right decks. REW and FF nudge the left deck. CYCLE toggles its loop.
- TRACK ◀ and ▶ switch between decks A/B and decks C/D (4-deck mode only).

The default control numbers are the Korg Kontrol Editor layout used in `algorithmic-sketchbook` (PR 61). They are not
checked on the hardware yet. If your unit sends different numbers, open the MIDI panel in the bottom-right corner and press
**Learn**, then move each control when asked (**Skip** passes one). Learned numbers override the defaults and are saved in this
browser. **Forget mapping** goes back to the defaults. The panel shows the bank and the mapped count.

Run `npm test` for the preset checks (Node 18 or newer; no other dependencies).

Known limits: the controller's LEDs are not driven, and buttons only act on press.
