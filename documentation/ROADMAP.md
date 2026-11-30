# Roadmap

This roadmap records the current DJ library state and the remaining work for
reliable, useful metadata in Rekordbox.

## 1. Current library status

- The initial inventory contained 642 MP3s (about 2.32 GB); no byte-identical
  MP3 duplicates were found.
- 591 MP3s with matching JSON metadata were renamed to `Artist - Title.mp3`.
  Album names disambiguate six colliding artist/title pairs. Their ID3 tags now
  include title, artist, album and release year where available, plus a custom
  `TXXX:YouTube ID` value. The ID remains in each JSON sidecar. Audio was not
  re-encoded.
- The 51 MP3s without a reliable JSON match were left unchanged.
- 861 matching source files were removed after verifying their MP3 copies,
  freeing about 6.55 GB. The cleanup manifest and MP3 rollback manifest are
  saved with the session artifacts and in the backup directory.
- A 2.21 GB backup of the original 591 MP3s is retained at
  `D:\DJ Tracks.pre-change-backup-20261119-1324` until the library is checked
  in Rekordbox.
- A later inventory still found 29 MP4 files; the previous cleanup attempt was
  denied access to these files by Windows. Recheck before retrying deletion.

## 2. Improve genre and mood metadata

- Current ID3 genre coverage is 523 of 642 MP3s, but 517 are tagged only as
  `Electronic`. No MP3s currently have an ID3 mood tag.
- The JSON sidecars contain YouTube categories and keyword tags, not dependable
  genre or mood fields. Treat those as clues, not canonical classifications.
- The approved approach is to combine curated metadata with locally generated,
  reviewable audio-analysis suggestions. Rekordbox is the target.
- Use the Discogs 519-style hierarchy for candidate labels and the local
  `laion/clap-htsat-fused` audio-text model (Apache-2.0) for suggestions. Audio
  stays on this computer.
- Propose one primary subgenre and an optional secondary label per track.
  Include model scores and source evidence; scores are uncalibrated and must
  not be treated as certainty.
- Mood suggestions should also be reviewed before applying. Leave uncertain
  classifications blank rather than inventing precise tags.
- Test how Rekordbox displays embedded genre and mood fields on sample copies
  before applying tags across the library.
- Produce a per-track preview with proposed genre, mood, source and confidence.
  Apply only after review, preserving the original MP3 backup until verified.

## 3. Filename and embedded metadata workflow

- Existing JSON-matched MP3s use artist/title filenames without video IDs; the
  video ID is stored in ID3 metadata and in the JSON sidecar.
- The batch downloader remains unchanged and still includes the video ID in
  filenames for new downloads. Align it with the library naming policy after
  resolving duplicate-name handling.
- The downloader embeds available metadata and thumbnail artwork. Verify its
  tags and display behavior separately from the manual updates to existing files.
- Preserve unmatched tracks and sidecars unless reviewed; do not treat a
  missing artist or JSON match as permission to delete or guess.

## 4. Audio quality and format

- MP3 remains the current library format. The existing files were not
  transcoded during metadata updates.
- The downloader uses MP3 quality 2, which is still provisional. Compare file
  size, source quality and Rekordbox compatibility before changing the policy.
- Consider AAC/M4A only after deciding how to avoid keeping redundant encodes.
  Re-encoding MP3 to AAC will not improve quality.

## 5. Download reliability

- The batch file uses its adjacent yt-dlp executable, Node.js, Brave cookies,
  an archive file and JSON sidecars. It does not keep source media after
  successful audio extraction.
- The initial Brave-cookie read was denied by Windows. Fully close Brave before
  retrying; cookies do not bypass account or video restrictions.
- Verify a small actual media download after updating yt-dlp and enabling
  Node.js; metadata extraction alone did not establish that HTTP 403 errors
  were resolved.
- Track unavailable, age-restricted and subscription-only items as skips or
  failures, not successful downloads.

## Completion criteria

- Genre and mood tags are consistent, evidence-based and visible in Rekordbox.
- Uncertain values are reviewable and never silently defaulted.
- MP3 audio remains unchanged unless a separate conversion policy is approved.
- Cleanup is limited to reviewed files with verified audio replacements, with a
  recovery path available until the library is checked.
