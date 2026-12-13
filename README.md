# DJ Library

Tools for building and browsing a DJ music library: download a YouTube playlist as MP3s, analyze and tag the tracks, and explore them in a local dashboard with a built-in DJ Desk.

## Layout

```
code/
  downloader/   yt-dlp, archive.txt (the downloaded video IDs), the original download .bat
  app/          analysis scripts, dashboard server, dashboard + DJ Desk UI
documentation/  downloader design notes (README.md) and its own ROADMAP.md
DJ Tracks/      the music and generated data (git-ignored, not in the repo)
ROADMAP.md      improvement options for the whole project
CLAUDE.md       short notes for Claude Code working in this repo
```

`DJ Tracks/` holds the mp3s, cover art, `.info.json` sidecars and generated files such as `analysis*.json`, `music_data.js`, `embedding.json`, `lyrics_data.js`, `tracks_data/` and `tracks_detail/`. None of it is committed. `yt-dlp.exe` is also git-ignored; download it from <https://github.com/yt-dlp/yt-dlp/releases> into `code/downloader/`.

## Requirements

- Windows, Node.js (npm scripts and yt-dlp's JS runtime) and FFmpeg on `PATH`
- Python 3 with `librosa`, `numpy`, `scikit-learn`, `mutagen`, `pillow` (optional, small cover copies), `faiss`, `tensorflow` and `tensorflow_hub` (and `demucs` for stem separation; see [documentation/STEMS.md](documentation/STEMS.md) to run it on the GPU)
- A browser signed in to YouTube if you want yt-dlp to borrow its cookies (choose which in the download settings, or none)
- Internet for the download, lyrics (LRCLIB) and MusicBrainz steps

## Library location and Python packages

The analysis scripts read the library folder from `code/app/dj_config.py`. The default is `E:\DJ Library\DJ Tracks`.
To use another folder, set `DJ_LIBRARY_DIR` before running a script (for example `set DJ_LIBRARY_DIR=D:\Music\DJ Tracks`).

The Python packages are listed in `requirements.txt` (`pip install -r requirements.txt`). Versions are not pinned yet.

## MIDI controller preset

The DJ Desk's **MIDI & mapping** panel (in Settings) has a preset picker. **Korg nanoKONTROL Studio** maps two decks (A and B):
faders for volume, tempo and crossfader, knobs for EQ and FX, buttons for cue, sync, hot cues, loops, play and beat jump.
The preset uses the Korg Kontrol Editor's default CC numbers, which are **not yet checked on hardware**. If the unit sends
other numbers, use **Learn by clicking** to change individual mappings. The preset is in `code/app/midi_presets.js`.

## Getting started

1. `npm run dashboard`, then open <http://127.0.0.1:8765/music_dashboard.html>.
2. On the **Analyze / Import** page set the playlist link on the Download card, tick **Download new tracks first** and press
   **Run all analysis**. Or from a terminal: `npm run update`.
3. Browse with the left menu. The DJ Desk stays pinned at the top.

The server listens on `127.0.0.1` only. Its endpoints have no authentication (see the Security section of [ROADMAP.md](ROADMAP.md)).

## npm scripts

Run from the repo root with `npm run <script>`.

| Script | Does |
|---|---|
| `download` | Run the original downloader `.bat`; it asks for the playlist link (or pass it as an argument) and ends with a `pause`. The dashboard's Download card does the same job without either |
| `dashboard` | Start the server at <http://127.0.0.1:8765/music_dashboard.html> |
| `analyze` | Run the basic, beats, advanced, instruments and waveform analyses in order |
| `analyze:basic` | BPM, key, loudness |
| `analyze:advanced` | Tonal balance, structure |
| `analyze:beats` | Beat grids for the DJ Desk waveforms |
| `analyze:instruments` | Instrument tagging (YAMNet) |
| `analyze:metadata` | Fill release date, country, genres and influences from MusicBrainz (only empty fields; `-- --dry-run`, `-- --write-tags` available) |
| `analyze:waveform` | Waveform and spectrum |
| `analyze:lyrics` | Fetch lyrics (tags first, then LRCLIB, a free service; only artist and title are sent) |
| `analyze:art` | Find tracks with no cover, look it up (Deezer, iTunes, MusicBrainz + Cover Art Archive; only artist and title are sent) and embed it in the file, so rekordbox and other software show it. Never replaces a real cover; `-- --replace-thumbnails` also swaps YouTube video frames (old picture backed up to `art_backup/`, `-- --restore` undoes it), `-- --dry-run` only reports |
| `lyrics:index` | Build the lyric search file, topic vectors and keywords |
| `tag` | Label and tag new files with subgenre, mood and descriptors |
| `infer` | Label tracks the tagger left Unclassified, from the same artist and from similar-sounding tracks |
| `bpm` | Re-fit every track's BPM to the chosen BPM range (no audio re-analysis) |
| `embed` | Place every track on the 2-D library map and compute sound vectors |
| `similar` | Build the similar-songs index |
| `export` | Rebuild `music_data.js` for the dashboard |
| `update` | `download`, `tag`, `analyze`, `analyze:lyrics`, `analyze:art`, `infer`, `bpm`, `embed`, `lyrics:index`, `analyze:metadata`, `similar`, `export` in sequence |

On the dashboard, **Run all analysis** runs the same steps (tag, analyses, lyrics, genre inference, BPM fit, map, lyric index,
metadata, similar songs, tags, export), optionally starting with the download. A step that fails is recorded and the run carries on.
The app data is exported automatically whenever a job finishes, and a **Reload to update** button floats over the bottom right when
new results are ready.

## Download

The Download card on the Analyze / Import page holds the playlist link and which browser's cookies yt-dlp should use (close that
browser first, or choose *none*). The link and browser are saved in `DJ Tracks/download_settings.json`, which is git-ignored, so your
playlist link never goes into the repo. It builds the yt-dlp command itself: MP3 with tags and cover art, files named
`Artist - Title [id].mp3`, written into `DJ Tracks/`.

Videos already in your library are never downloaded again. Before each run the job adds the ids of everything in `DJ Tracks/` (from file
names and `.info.json` files) to `code/downloader/archive.txt`. When a download finishes, run the analysis to label and analyse the new
tracks. An explicit `download_command` in `DJ Tracks/jobs_config.json` still overrides all of this.

## Pages

The dashboard keeps the DJ Desk pinned at the top, a menu on the left, and the selected page on the right; only the page scrolls.

- **Overview, Tracks, Genres, Graphs, Playlists:** browse and edit the library. Tonal balance is shown as a radar chart on the
  Overview, Genres and Song pages.
- **Song:** opens from any track. Energy (a fine curve), waveform and a spectrogram "waterfall" share one time axis, with a tonal-balance
  radar, tags, similar songs and lyrics. Buttons load it into a deck, add it to a playlist or ask for the next track. The fine energy curve and
  waterfall are computed the first time you open a track (a few seconds) and then saved in `DJ Tracks/tracks_detail/`.
- **Library map:** every track placed by how it sounds (t-SNE of tempo, loudness, tonal balance, instruments), coloured by genre, BPM, loudness
  or whether it has lyrics. Click a point to open the song.
- **Next track:** suggests what to play after a track (a deck, or any track), ranked on six layers you weight with sliders: genre, tempo, key,
  sound, energy and lyrics. Presets: Same vibe, Smooth mix, Change it up.
- **Lyrics search:** whole-word search across all lyrics, with matching phrases ranked first. Lyrics come from `analyze:lyrics`; tracks with
  none (about 40%) are mostly instrumentals or missing from LRCLIB.
- **Analyze / Import:** run any analysis or all of them, with progress, cache status, refresh and clear buttons, the BPM range and the download settings.

On the decks, **Master** makes one deck the sync master: the other decks' Sync buttons match its tempo. With no master chosen, Sync follows
the other playing deck.

## Caches, retries and refresh

Each analysis saves its results per track (`DJ Tracks/analysis*.json`) and only does new work on the next run. A cached
result only counts as done if it is **complete**: a failed track, an empty result or a missing field is retried on the
next run (up to 3 tries, tracked in `analysis_attempts.json`, so a hopeless track does not loop forever).

- **Start** on the dashboard (or `npm run analyze:basic`) processes new tracks and retries incomplete ones.
- **Refresh run** redoes every track and ignores the cache (`npm run analyze:basic -- --refresh`). An old result is kept
  for any track the new run fails on. **Refresh all** does this for every analysis.
- **Clear cache** deletes that analysis's cache file after a confirmation.
- Each analysis card on the dashboard shows how many tracks are complete, incomplete or not processed yet.

## BPM range

Beat trackers often report half or double the real tempo. The basic analysis folds each estimate (raw/2, raw, raw*2) into a
BPM range you choose: set **Min/Max BPM** on the Basic analysis card in the dashboard (presets included) and press *Save and apply*.
The range is saved in `DJ Tracks/bpm_settings.json`. Applying it re-fits every track from its stored raw estimate in seconds, with no
re-analysis, then refreshes the app. *Narrow by genre* also fits each track into a typical tempo window for its genre (hip-hop
80-105, house 115-132, ...), always kept inside your range. `npm run bpm` re-fits from the command line.

## Genre labels

The tag step labels new tracks (an LLM if `OPENROUTER_API_KEY` is set, otherwise the artist rules in
`DJ Tracks/subgenre_rules.json`). Tracks that come back Unclassified are retried on every run, so new rules or a new key
take effect. `npm run infer` then labels what is left from the same artist's tracks and from similar-sounding tracks. Those
rows show confidence **Inferred** and are never allowed to overwrite a real label. `python code/app/infer_genres.py
--validate` reports how accurate this is on tracks that already have labels.

## More

- [ROADMAP.md](ROADMAP.md): improvement options for the whole project
- [documentation/README.md](documentation/README.md): downloader design decisions
- [documentation/ROADMAP.md](documentation/ROADMAP.md): downloader and Rekordbox metadata plan
- [documentation/TUTOR.md](documentation/TUTOR.md): the DJ tutor (guided lessons) and how to add lessons
