# Recording a show

The DJ Desk can record the mains mix to a file. It records the same signal that goes to the speakers: the master after the limiter, so the
microphone is in it when the mic is on. The monitor (headphone) cue is not.

- **Start and stop:** the red **REC** button at the bottom right of the desk, or Settings > Recording. While recording the button turns red and
  shows the elapsed time, and the Settings line shows the file name.
- **Format:** WebM/Opus, 128 kbit/s. Browsers cannot make MP3 with MediaRecorder; convert afterwards if you need one
  (`ffmpeg -i show.webm show.mp3`).
- **Where it goes:** `Recordings` next to the `DJ Tracks` folder (for example `E:\DJ Library\Recordings`). Change it in Settings > Recording to
  any full folder path; the choice is saved by the local server in `DJ Tracks/recording_settings.json`. Names are
  `show-YYYY-MM-DD_HH-MM-SS.webm` in local time and never overwrite an existing file.
- **If the app closes mid-show:** the browser sends the audio to the local server every second and the server appends it to the file straight
  away, so everything up to the last second is on disk and plays. (Closing the window while recording also shows the browser's "leave site?" prompt.)
  The server must keep running for the whole recording.
- Recording is separate from Icecast streaming (PR #30); each takes its own tap from the post-limiter master, so either can run alone or both together.

Code: `code/app/recorder.js` (state, naming), `code/app/recordings.py` (files, folder setting), endpoints `/api/record/*` and `/api/record-settings` in `dashboard_server.py`.
