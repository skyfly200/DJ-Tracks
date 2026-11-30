# DJ Playlist Downloader

This folder documents the playlist download workflow, its current design, and
planned improvements. The downloader is [download-DJ-playlist.bat](../code/downloader/download-DJ-playlist.bat).

## Tools and references

- **yt-dlp** downloads playlist media and writes the metadata sidecar files.
  - Project and installation: <https://github.com/yt-dlp/yt-dlp>
  - Command-line options: <https://github.com/yt-dlp/yt-dlp#usage-and-options>
  - YouTube JavaScript runtime and challenge solver setup (EJS): <https://github.com/yt-dlp/yt-dlp/wiki/EJS>
- **Node.js** is selected as yt-dlp's JavaScript runtime by `--js-runtimes node`.
  The EJS guide lists supported runtime versions and setup steps:
  <https://github.com/yt-dlp/yt-dlp/wiki/EJS#node>
  - Node.js downloads: <https://nodejs.org/en/download>
- **FFmpeg / ffprobe** are used by yt-dlp for audio extraction and conversion:
  <https://github.com/yt-dlp/yt-dlp#dependencies>

The batch file runs the `yt-dlp.exe` stored beside it. Node.js and FFmpeg must
also be installed and discoverable by yt-dlp.

## Current design decisions

- `DOWNLOAD_PATH` and `ARCHIVE_FILE` use `%~dp0`, so downloads go into the
  `DJ Tracks` folder two levels up (the repo root) and the archive stays beside the script.
  Moving the script and its data together preserves these relative locations.
- The script uses the adjacent yt-dlp executable rather than a PATH-installed
  copy, keeping the downloader version tied to the folder.
- `--js-runtimes node` explicitly selects Node.js for YouTube's JavaScript
  challenges. Runtime setup and yt-dlp updates are separate requirements.
- `--cookies-from-browser brave` lets yt-dlp use the local Brave session for
  videos requiring account authentication. Browser cookies are sensitive and
  must not be copied into shared logs or committed files. This cannot grant
  access to videos the account is not entitled to view. The initial test could
  not read Brave's cookie database; fully close Brave before retrying.
- The download archive lets yt-dlp remember completed video IDs and avoid
  downloading those entries again on later runs.
- `--write-info-json` keeps a JSON metadata sidecar for each processed item.
  These files are intended as a source for improving titles and embedded tags.
- `-x --audio-format mp3` extracts audio and converts it to MP3 for DJ-library
  compatibility. The current command sets `--audio-quality 2`; treat this as
  provisional until the quality-versus-space policy is tested and agreed. MP3
  is lossy, and conversion cannot restore quality missing from the source.
- The output template uses artist/creator/uploader and track/title metadata,
  falls back to `Unknown Artist`, and includes the video ID to distinguish
  same-named tracks.
- `--embed-metadata --embed-thumbnail` embeds available metadata and artwork
  in downloaded audio. The `.info.json` sidecar is also retained.
- Source media is not explicitly kept after extraction, avoiding the extra
  video files created by yt-dlp's `-k` option.
- Unavailable videos, age restrictions, Premium requirements, and media-server
  errors can still prevent downloads; authentication and JavaScript support
  do not bypass access restrictions.

## Related documentation

- [Roadmap](ROADMAP.md) tracks the planned library cleanup and metadata work.
- The existing `ty-dlp cmds.txt` file contains an older example command; verify
  its paths and output template before reusing it.
