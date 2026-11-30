# DJ Library

Tools for building and browsing a DJ music library: download a YouTube playlist as MP3s, analyze and tag the tracks, and explore them in a local dashboard with a built-in DJ Desk.

## Layout

```
code/
  downloader/   yt-dlp playlist downloader, archive.txt (downloaded video IDs)
  app/          analysis scripts, dashboard server, dashboard + DJ Desk UI
documentation/  downloader design notes (README.md) and ROADMAP.md
DJ Tracks/      the music and generated data (git-ignored, not in the repo)
```

`DJ Tracks/` holds the mp3s, cover art, `.info.json` sidecars and generated files such as `analysis*.json` and `music_data.js`. None of it is committed. `yt-dlp.exe` is also git-ignored; download it from <https://github.com/yt-dlp/yt-dlp/releases> into `code/downloader/`.

## Requirements

- Windows, Node.js (npm scripts and yt-dlp's JS runtime) and FFmpeg on `PATH`
- Python 3 with `librosa`, `numpy`, `mutagen`, `faiss`, `tensorflow_hub` (and `demucs` for stem separation)
- Brave, closed during downloads (the downloader reads its cookies)

## npm scripts

Run from the repo root with `npm run <script>`.

| Script | Does |
|---|---|
| `download` | Download new tracks from the playlist (yt-dlp, MP3, metadata and thumbnail embedded) |
| `dashboard` | Start the server at <http://127.0.0.1:8765/music_dashboard.html> |
| `analyze` | Run the basic, advanced, instruments, metadata and waveform analyses in order |
| `analyze:basic` | BPM, key, loudness |
| `analyze:advanced` | Tonal balance, structure |
| `analyze:beats` | Beat tracking (not part of `analyze`) |
| `analyze:instruments` | Instrument tagging (YAMNet) |
| `analyze:metadata` | MusicBrainz metadata |
| `analyze:waveform` | Waveform and spectrum |
| `tag` | Label and tag new files with subgenre, mood and descriptors |
| `similar` | Build the similar-songs index (not part of `update`) |
| `export` | Rebuild `music_data.js` for the dashboard |
| `update` | `download`, `tag`, `analyze`, `export` in sequence |

`download` ends with a `pause`, so `update` waits for a keypress after the download step.

## Typical workflow

1. `npm run update` to fetch and process new tracks.
2. `npm run dashboard`, then open the dashboard to browse, edit tags and use the DJ Desk. The dashboard can also start the analysis jobs itself.

## More

- [documentation/README.md](documentation/README.md): downloader design decisions
- [documentation/ROADMAP.md](documentation/ROADMAP.md): planned improvements
