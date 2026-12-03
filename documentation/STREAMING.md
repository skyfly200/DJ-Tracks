# Streaming the mains to Icecast

Settings (gear icon) > **Streaming (Icecast)**. Enter the server host, port, mount point, source password and bitrate, then **Go live**.

- The stream is the mains after the limiter, so it includes the microphone when that is on. It is not affected by the mains output device.
- The browser encodes Opus in WebM with `MediaRecorder` and posts the chunks to `dashboard_server.py` (`/api/stream/*`), which holds the
  connection to Icecast (`icecast_source.py`, HTTP `PUT` with the `source` user). Icecast 2.4 or later serves `audio/webm`; use a mount that ends in `.webm`.
- If the connection drops, the server reconnects after 1, 2, 4, 8, 15 and then every 30 seconds, up to 12 failed attempts in a row, and the
  encoder restarts so the new connection gets a fresh header. A wrong password is not retried. Mid-stream gaps while reconnecting are not buffered.
- The password is saved in the browser's local storage on this computer (separate from the other settings) and is sent only to the local desk
  server. It is never returned by the API or written to logs.
- Shoutcast is not supported yet. `icecast_source.py` keeps the connection and request code apart from the encoder so a Shoutcast (ICY) source can be added later.

Tests: `npm test` (browser side, mocked recorder) and `npm run test:icecast` (server side, against a fake Icecast on localhost).
