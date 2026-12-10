# Roadmap: improvement options

Ideas for improving the DJ Library, grouped by area. Each has a rough size (S: an hour or two, M: a day, L: several days) and
why it matters. Nothing here is committed to; it is a menu. The downloader and Rekordbox metadata plan lives in
[documentation/ROADMAP.md](documentation/ROADMAP.md).

## Highest value first

| # | Option | Size | Why |
|---|---|---|---|
| 1 | Set `OPENROUTER_API_KEY` for genre labelling | S | 103 tracks are still Unclassified. The audio inference only labels about a fifth of those, and an LLM covers the rest. |
| 2 | A wider lyrics source (Genius or Musixmatch key) | M | LRCLIB has about 60% of the library. A second source would fill much of the gap. |
| 3 | Add `requirements.txt` and a setup check | S | Python dependencies are only listed in the README. A new machine has to guess. |
| 4 | Automated tests for the pure logic | M | Cache rules, BPM folding, next-track scoring and lyric search have no tests. Regressions only show up by eye. |
| 5 | Protect the local server's POST endpoints | S | See "Security" below. Any web page open in your browser can currently send requests to it. |
| 6 | Re-run the incomplete analyses | S | Instruments (243) and metadata (313) have gaps the new retry logic will fill. Press Run all analysis. |

## Lyrics

- **Broader sources:** Genius or Musixmatch (free accounts, API keys), tried after LRCLIB for the tracks it misses. (M)
- **Transcribe vocals locally** with Whisper or faster-whisper for tracks no source has. Slow on CPU, and it can invent words on
  instrumentals, so it needs a vocal detector in front of it. (L)
- **Paste or edit lyrics by hand** on the Song page, saved over the fetched version. (S)
- **Better vocal and instrumental detection.** The YAMNet instrument scores are weak (a median of 1% for vocals on every
  track), so they cannot separate vocal tracks from instrumentals. A dedicated vocal detector would also improve the
  Sound layer in next-track matching. (M)
- **Language detection** so non-English lyrics (some are Korean, Spanish, French) get the right stop words in the topic model and
  can be filtered. (S)
- **Lyric topics:** label the topic clusters with readable names, and show a "mood from lyrics" score. (M)

## Genre, tags and metadata

- **LLM labelling for the rest** (see top table), plus a review queue for the Inferred and low-confidence rows. (M)
- **Show the inference reasoning**: which artist or neighbouring tracks led to a label, and let you accept or reject it in
  one click. (M)
- **Fill MusicBrainz gaps**: 180 entries are incomplete and 133 tracks were never looked up. Add Discogs or Spotify-style
  lookups for release year and label. (M)
- **Write results back to the files** (BPM, key, energy, genre, mood) as ID3 tags so Rekordbox and other tools can read them. The
  `track_metadata.py --write` option exists, but is not part of the pipeline or the dashboard. (M)
- **Duplicate and near-duplicate finder** (same song, different remix or upload) using the audio features. (M)

## Analysis quality

- **BPM**: use a stronger tempo estimator (for example one built for electronic music), analyse more than the first 60 seconds,
  and allow a manual BPM override per track that survives re-analysis. Half or double-time folding is only a guess. (M)
- **Key detection**: compare the current profile-matching result against a better algorithm, and allow manual overrides. (M)
- **Energy rating**: a single 1 to 10 energy score per track, as DJ software shows, derived from the energy curve. (S)
- **Beat grid**: shift the grid when it is out of phase, and mark downbeats rather than assuming every fourth beat. (M)
- **Sections**: name them (intro, build, drop, break, outro) so the Song page and loops can use them. (M)

## Library map and matching

- **Map interactions**: zoom and pan, lasso a region to make a playlist, search to highlight, and draw lines between tracks that
  are similar by lyrics. (M)
- **UMAP instead of t-SNE** for a more stable layout when tracks are added (needs another dependency). (S)
- **Next track**: weight by energy direction ("lift" versus "cool down"), add the +1 and +7 harmonic moves, avoid repeating the
  same artist, and learn from tracks you actually play together. (M)
- **Set planner**: chain suggestions into a whole set with an energy arc. (L)
- **Smart playlists** defined by filters (BPM range, key, genre, lyric themes) that update as the library grows. (M)

## DJ Desk

- **Sync**: align beat phase as well as tempo, add a "sync lock" that keeps decks together, and show the master on the waveform. (M)
- **Waveform**: colour by frequency band, click-to-preview on the Song page, and draw cue points on the waterfall. (M)
- **Scratch wheel**: real reverse playback. The audio element can only play forward, so this needs a Web Audio buffer
  engine. (L)
- **Loops and cues**: save them with the track (they are stored per browser now) and export them to Rekordbox. (M)
- **Mixer**: a per-channel filter knob, headphone cue mix, and recording the master output. (M)
- **Stems**: Demucs separation works on demand, on the GPU when available, with progress on the deck (documentation/STEMS.md). Cache the results. (S)

## Pipeline and reliability

- **Scheduled runs**: download and analyse new tracks automatically at a set time. (S)
- **Job log history**: keep the last few runs per job rather than only the latest log. (S)
- **Resume a stopped Run all** from the step where it stopped. (S)
- **Smaller data file**: `music_data.js` is about 3 MB and loads at startup. Split the heavy parts (sections, similar lists, lyrics
  vectors) and load them on demand. (M)
- **Download**: show per-video progress, retry failed videos, and warn when the chosen browser is open. (S)
- **Error reporting**: surface a failed job's last error in the card header, not only in "Recent output". (S)

## Security

The dashboard server listens on `127.0.0.1` only, which is good, but its POST endpoints (start or stop jobs, clear caches, change
settings, run downloads) have no authentication. Any web page you open could send a request to
`http://127.0.0.1:8765/api/...`. Cheap fixes (S):

- reject requests whose `Origin` or `Host` header is not the dashboard itself,
- require a per-session token that the dashboard page sends with every POST,
- keep the server bound to localhost.

Checked on 2026-12-10: a POST with `Origin: https://evil.example` still changes settings (log F2). Also, `serve_file` lets a
folder next to the library be read when its name starts with `DJ Tracks` (for example `DJ Tracks old`), because the check is a
plain text prefix (log F1). Compare with `LIB + os.sep` instead (S).

Also: never put browser cookies or API keys in `jobs_config.json` or any committed file (the download cookies are read straight
from the browser by yt-dlp and are not stored).

## UI/UX ideas (catalog, not built)

Found in the hand-test round of 2026-12-10 ([log](documentation/HAND_TESTING.md)). None of these is built yet. Most valuable
first in each group.

DJ Desk:

- **Library Play never takes a deck that is on air.** With decks A and B both playing, Play on a library track replaces deck
  A (`window.djPlay` falls back to the first deck). Send it to a stopped deck, or say "no free deck" and do nothing. (Log F3.)
- **Lock a playing deck.** Auto and Random refuse a playing deck ("this deck is playing"), but the track picker and
  drag-and-drop load onto it and cut the track on air. Use the same guard, or ask first, like a CDJ's load lock.
- **Searchable track picker.** Each deck's picker is a plain list of the whole library. For a large library, a type-to-search
  picker (reuse `library_search.js`) is faster than scrolling.
- **One download per track load.** Each load fetches and decodes the whole MP3 a second time for the waveform envelope
  (`loadEnvelope`). With four decks this is four full decodes in memory. Check on the PC whether loads stutter; if so, decode
  in the worker or reuse the decoded audio.
- **Labels for screen readers.** The rekordbox "Filter tracks" box has only a placeholder, and the mapping panel's control
  picker has no label. Add `aria-label`s.

Dashboard:

- **Fix the Genres caption.** It says "Pick a style in the dropdown to move a track", but the edit is the pencil button
  ("Edit tags"). Say "Press the pencil to edit a track's tags".
- **Point the "No audio analysis yet" message to the Analyze page.** It tells the user to run scripts by hand; the Analyze
  page's Run all does this.
- **Keep playlists and tag edits outside the browser.** They live in `localStorage` only, so clearing browser data loses
  them, and the Electron app (its own storage) does not see the ones made in Edge. Save them to a file in the library through
  the server, or add Export and Import.
- **Rename a playlist.** Playlists can be made, reordered and deleted, but not renamed.

## Not yet tried in a real browser or session

These were built and checked in code and screenshots, but not exercised by hand. They are worth a quick try before relying on
them:

- the real download (only a simulated run was done),
- the floating "Reload to update" button (it only appears when new data is ready),
- the scratch wheel's sound, the sync-master behaviour, and the hot-cue pads,
- adding a song to a playlist from the Song page, and the Genres page radar,
- Run all analysis end to end with the download step switched on.

The full list of checks for the DJ PC, and what passed on the cloud machine, is in
[documentation/HAND_TESTING.md](documentation/HAND_TESTING.md).

## Housekeeping

- Remove the old `D:\DJ Tracks` path mentioned in a few script docstrings.
- Convert the line endings once (the repo mixes LF and CRLF, which causes git warnings on every commit). A `.gitattributes` file
  would settle it.
- The nested `.git` inside `DJ Tracks/` still holds the old history of the scripts. Delete it or archive it now that the root
  repo owns the code.
