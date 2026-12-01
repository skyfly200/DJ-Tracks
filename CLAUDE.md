# CLAUDE.md

Local DJ music library tool: download a YouTube playlist, analyze the tracks, browse them in a dashboard with a DJ Desk. Windows,
Python scripts plus a single-page Vue dashboard. See [README.md](README.md) for what each part does and [ROADMAP.md](ROADMAP.md) for ideas.

## Layout

- `code/app/` all the code: `analyze_*.py`, `tag_subgenres.py`, `infer_genres.py`, `fix_bpm.py`, `embed_library.py`, `lyrics_index.py`,
  `export_music_data.py`, `dashboard_server.py`, `music_dashboard.html` (Vue + Vuetify from a CDN), and the DJ Desk
  (`dj_desk*.html`, `dj_engine.js`, `dj_desk.css`).
- `code/downloader/` yt-dlp and `archive.txt`.
- `electron/` desktop app: starts `code/app/dashboard_server.py` and shows the dashboard in one window. Own `package.json`;
  `npm run desktop` runs it. See `electron/README.md`.
- `DJ Tracks/` the mp3s and every generated data file. **Git-ignored. Never commit it.** The scripts hardcode
  `E:\DJ Library\DJ Tracks` (`MUSIC_DIR`).

## Commands

- `npm run dashboard` starts the server on port 8765. `npm run update` runs the whole pipeline. Other scripts are in `package.json`.
- Python: `python -X utf8 code/app/<script>.py`. Every analysis accepts `--limit N` and `--refresh`.

## Conventions

- Analyses go through `cache_utils.Cache`: a result only counts as done if complete, incomplete ones are retried up to 3 times, and a
  failed refresh keeps the old result. New analysis scripts should follow the same pattern and add a validator in `cache_utils.py`.
- Jobs and the Run all order live in `dashboard_server.py` (`JOBS`, `JOB_INFO`, `PIPELINE`, `AUTO_EXPORT`). A new job needs entries there.
- The dashboard reads `music_data.js`, written by `export_music_data.py`. Writes to shared data files must be atomic (write a temp file,
  then `os.replace`), because several jobs can finish at once.
- The DJ Desk is mounted into `#dj-mount` and talks to the dashboard through `window.djDecks`, `window.djLoadDeck`, `window.djPlay` and
  `window.djTrackData`. Other sources add tracks with `window.djAddTracks` (see the rekordbox import, `rekordbox*.js`).
- `npm test` runs the Node tests in `tests/` (rekordbox parsers against real rekordbox files in `tests/fixtures/rekordbox/`).
- `dj_desk_markup.html` is fetched at runtime, so edit it directly; keep its `<div>` tags balanced.

## Working here

- Check UI changes in a browser. Headless Edge works: run the server on another port (for example 8799) and use a throwaway
  `--user-data-dir`. The user usually has their own server on 8765, so do not stop it, and never kill all browser processes.
- Dashboard deep links for testing: `?tab=<page>`, `?track=<number>`, `?q=<lyric search>`.
- Shell heredocs can mangle backslashes in regexes and `\n`. For files with those, write a patch file with the Write tool or use Edit.
- The repo mixes LF and CRLF line endings, so git warns on every commit. That is expected.
- Commit only when asked, and not the data files. Do not push unless a remote exists and the user asks.
