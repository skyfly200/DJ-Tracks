# DJ Tracks desktop app (Electron)

One window for the whole app. On launch it starts `code/app/dashboard_server.py`
with your Python, waits for it on `http://127.0.0.1:8765`, then shows the library dashboard
or the DJ desk. Quitting stops the server and any jobs it started.

Nothing outside this folder changed: the web app and the Python backend run
exactly as they do in a browser.

## Run it (dev)

```bash
cd electron
npm install        # once; or, from the repo root: npm run desktop:setup
npm start          # or, from the repo root: npm run desktop
```

Electron is already listed in `electron/package.json`, so there is no need to
`npm install electron` in the repo root.

In dev the DJ Library folder is the repo root, so it works from your existing
checkout: the server runs from `code/app/` and finds the music and generated
data in `DJ Tracks/`, as with `npm run dashboard`.

- **View → Library dashboard / DJ desk** (Ctrl/Cmd+1, Ctrl/Cmd+2) switches pages.
- **File → Choose Python…** picks the interpreter that has your packages.
- **File → Change DJ Library folder…**, **Restart backend**, **Open backend log**.
- If a server is already running on port 8765 (started by hand), the app uses it
  and leaves it running on quit.

Python is found in this order: `DJ_TRACKS_PYTHON`, the one chosen in the menu,
a `.venv` / `venv` / `env` in the DJ Library folder, then `py -3` / `python`
(Windows) or `python3` / `python`. The DJ Library folder can also be set with
`DJ_TRACKS_LIBRARY`.

## Build installers

```bash
npm run dist:win     # NSIS installer  -> dist/DJ Tracks Setup 0.1.0.exe
npm run dist:mac     # dmg (build on a Mac)
npm run dist:linux   # AppImage + tar.gz
npm run pack         # unpacked app folder only, fastest check
```

Build each OS on that OS (or in CI with a matrix). Installers are unsigned, so
Windows SmartScreen and macOS Gatekeeper will warn until a signing certificate
is added. No app icon is set yet; add `build/icon.png` (512×512) and
electron-builder picks it up.

On first launch, a packaged app asks for the DJ Library folder (the one with
`code/` and `DJ Tracks/` inside) and remembers it.

## Tests

```bash
npm test   # needs Python 3 on PATH and port 8765 free
```

Starts the real `dashboard_server.py`, checks the reuse path, stops it, and
checks that a crashing server's error reaches the user.

## How the pieces fit

**Python backend: spawned, not bundled (for now).** The server and every job run
with *your* Python, the same way you run them today. This is deliberate:

- The jobs run scripts as `sys.executable script.py` and `python -m demucs.separate`.
  A PyInstaller build freezes `sys.executable` into the app binary, so every job
  and stem run would break without reworking how jobs are launched.
- The heavy dependencies are machine specific: PyTorch with the right CUDA
  (or ROCm / MPS) build for stem separation, TensorFlow for YAMNet, Faiss,
  librosa. Bundling them makes a 3–6 GB installer per GPU flavour, and the
  CUDA build still has to match the user's driver.
- The music folder is found relative to the code (`code/app/../../DJ Tracks`),
  and the analysis scripts hardcode `E:\DJ Library\DJ Tracks` (`MUSIC_DIR`), so the
  code has to sit in your DJ Library folder today.

**Path to a fully self-contained installer**, once the open PRs settle:

1. Let `dashboard_server.py` (`LIB`) and the analysis scripts (`MUSIC_DIR`) take
   the music folder from an env var such as `DJ_TRACKS_MUSIC`. Code and data are
   already in separate folders, so this is a small change.
2. Ship the scripts and a standalone Python (python-build-standalone) as
   `extraResources`, and on first run create a venv in the user data folder,
   installing light packages from a lock file.
3. Install PyTorch on demand from the Stems settings, picking the CUDA / ROCm /
   CPU / MPS wheel index for the machine. Stem separation stays optional.

**Permissions.** Web MIDI (`midi`, `midiSysex`), audio devices (`media`,
`speaker-selection`) and fullscreen are granted automatically, but only for
pages served by the local backend. Autoplay is allowed so MIDI or Leap input
can start a deck without a click, and background throttling is off so decks
keep time when the window is not focused.

**Leap Motion** works as in the browser: the page connects to the Leap service's
WebSocket on `127.0.0.1:6437`; Electron does not block it.

**Network.** The dashboard loads Vue / Vuetify and Google Fonts from CDNs, so the
first load needs internet, as in the browser. Vendoring those files would make
the app work fully offline.

## Known limits

- Job status uses `tasklist` / `taskkill` and the downloader uses `yt-dlp.exe`,
  so jobs and downloads only work on Windows. The desktop app itself runs on
  macOS and Linux.
- The server port is fixed at 8765, so only one copy runs at a time (the app
  enforces a single instance).
