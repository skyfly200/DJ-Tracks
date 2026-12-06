# Reading a rekordbox library

The DJ Desk can read a rekordbox library directly in the browser. Nothing is uploaded: files are picked with the
browser's file and folder pickers and parsed by `code/app/rekordbox.js`. The import buttons (`code/app/rekordbox_import.js`) are in Settings under "Rekordbox import"; the library browser sits under
the desk.

## What rekordbox stores, and where

| Source | Where it comes from | What we read | Audio |
|---|---|---|---|
| **USB / SD export** | rekordbox "Export" to a stick for CDJs / XDJs | `PIONEER/rekordbox/export.pdb`: tracks, artists, albums, genres, labels, keys, colours, playlist tree, CDJ play history | On the stick, under `Contents/` |
| **ANLZ analysis files** | Same stick, `PIONEER/USBANLZ/Pxxx/xxxxxxxx/ANLZ0000.DAT / .EXT / .2EX` (path stored per track in `export.pdb`) | `.DAT`: beat grid (PQTZ), hot and memory cues (PCOB), 400-point preview waveform (PWAV). `.EXT`: named and coloured cues (PCO2), 150/s detail waveform (PWV3), colour waveform (PWV5), phrase analysis (PSSI, XOR-masked by rekordbox 6+) | n/a |
| **rekordbox XML** | rekordbox: File > Export Collection in xml format | Tracks, tempo markers (beat grid), hot cues with colours, memory cues, loops, playlist tree | Not included. The XML has absolute paths (`file://localhost/C:/...`) a browser cannot open, so tracks are matched by file name to this library or to a linked music folder |
| **master.db** (rekordbox 6/7 local library) | `%APPDATA%/Pioneer/rekordbox/master.db` | Not read in the browser (see below) | |
| **exportLibrary.db** ("OneLibrary", rekordbox 7 / newer devices) | Newer USB exports, alongside or instead of export.pdb | Not read yet (see below) | |

## How the import works

**Open USB export…** asks for the stick's root folder (a `webkitdirectory` picker, supported by Chrome, Edge, Firefox
and Safari). `export.pdb` is parsed up front, so the track list and playlists appear at once. Audio files on the stick
become `blob:` URLs. A track's ANLZ files are read only the first time it is loaded on a deck, so a stick with
thousands of tracks imports in a moment.

**Open rekordbox XML…** parses the collection. A track whose file name matches one already in this library (the
`music_data.js` export) is merged: it gains the rekordbox cues and the rekordbox beat grid (which wins over the library's own estimate, since rekordbox grids are usually hand-checked). Other
tracks need **Link music folder…** to find their audio.

On the deck:

- Pads 1-4 fall back to rekordbox hot cues A-D. A pad you set yourself wins, and right-clicking clears only your own pad.
- Memory cues show as triangles along the top of the zoomed waveform, and phrases (Intro, Verse, Chorus, Outro...)
  as green markers along the bottom.
- The rekordbox beat grid drives the desk's beat lines and beat loops, and the ANLZ detail waveform fills in when the
  track has no waveform of its own.

## Prior art this is built on

- [Deep Symmetry crate-digger](https://github.com/Deep-Symmetry/crate-digger): Kaitai Struct specs
  `rekordbox_pdb.ksy` and `rekordbox_anlz.ksy` plus an analysis PDF. This is the reference for the binary layouts.
- [pyrekordbox](https://github.com/dylanljones/pyrekordbox) (MIT, Python): XML, ANLZ, `master.db` (SQLCipher) and
  OneLibrary. Its test data is reused here as fixtures.
- [rekordcrate](https://github.com/Holzhaus/rekordcrate) (Rust) and [prolink-connect](https://github.com/EvanPurkhiser/prolink-connect)
  (TypeScript, reads export.pdb over the Pro DJ Link network).

We wrote our own small parser instead of compiling the Kaitai specs to JavaScript: the runtime plus generated code is
far larger than the ~450 lines needed, and this way it runs unchanged in the browser, a Worker or Node.

## Tests

```
npm test
```

The fixtures in `tests/fixtures/rekordbox/` are a real rekordbox export (6 tracks, playlists, ANLZ files for two
tracks) and a rekordbox 5 XML of the same collection. The cue tests build PCOB/PCO2 sections from the published layout
because the fixtures have no cues set.

## Not done yet, and how

- **The local rekordbox library (`master.db`)** is SQLCipher-encrypted. pyrekordbox opens it with a well-known key, but
  doing that in a browser means shipping a SQLCipher WASM build and the key. Better fit: add an optional step to the
  Python pipeline (`code/app/export_music_data.py`) that uses pyrekordbox to pull cues, grids and playlists into `music_data.js`.
  Until then, the XML export covers the same data.
- **OneLibrary (`exportLibrary.db`)**: also SQLCipher. Same approach as master.db.
- **Remember a stick between visits**: Chromium's `showDirectoryPicker()` handles can be stored in IndexedDB and
  re-opened with one permission click. Today you pick the folder again each session.
- **Hot cues E-H and cue colours on the pads**: the desk has 4 pads. Showing all 8 and using rekordbox's colours is a
  small change once the pad layout is settled.
- **3-band waveform (PWV6/PWV7 in .2EX) and colour waveform (PWV5)**: parsed (PWV5) or easy to add, not drawn yet.
- **My Tags (`exportExt.pdb`)**: same page format as export.pdb, different row types; worth adding for playlist building.
- **Writing back** (exporting the app's cues to rekordbox XML) is straightforward with the XML format and would let
  cues set here travel to CDJs via rekordbox.
