/* Time-stamped lyric lines for the deck waveforms. Pure logic, no DOM: works in the browser (window.LyricLines) and in Node (module.exports).
   A track's lines are [[seconds, text], ...] sorted by time (made by lrc_utils.py from the LRCLIB synced lyrics). A line lasts until the next one starts.
   Tracks with no synced lyrics have no lines; every function then returns nothing and never throws. */
(function (root) {
  // the scrolling strip needs room for readable text: this many pixels per second of music or more
  const STRIP_MIN_PX_PER_SEC = 30;

  function clean(lines) {
    return Array.isArray(lines) ? lines : [];
  }

  // index of the line that is on at time t (the last one that started at or before t), or -1 before the first line
  function indexAt(lines, t) {
    lines = clean(lines);
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid][0] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  // the line on at time t and the one after it. Empty lines (instrumental gaps) give text ''.
  function around(lines, t) {
    lines = clean(lines);
    const i = indexAt(lines, t);
    const cur = i >= 0 ? lines[i][1] : '';
    let next = '';
    for (let j = i + 1; j < lines.length; j++) { if (lines[j][1]) { next = lines[j][1]; break; } }
    return { index: i, current: cur, next };
  }

  function stripVisible(zoom, widthPx, durationSec) {
    if (!(zoom > 0) || !(widthPx > 0) || !(durationSec > 0)) return false;
    return zoom * widthPx / durationSec >= STRIP_MIN_PX_PER_SEC;
  }

  // the labels for the strip: lines that overlap the visible window t0..t1 (seconds), placed in pixels across widthPx.
  // x1 is where the next line starts (or the window end for the last one), so a label can be clipped to its own span.
  function stripItems(lines, t0, t1, widthPx) {
    lines = clean(lines);
    if (!lines.length || !(t1 > t0) || !(widthPx > 0)) return [];
    const k = widthPx / (t1 - t0), out = [];
    let i = Math.max(0, indexAt(lines, t0));
    for (; i < lines.length; i++) {
      const start = lines[i][0];
      if (start > t1) break;
      const end = i + 1 < lines.length ? lines[i + 1][0] : t1 + 1;
      if (end < t0 || !lines[i][1]) continue;
      out.push({ index: i, text: lines[i][1], x0: (start - t0) * k, x1: (end - t0) * k });
    }
    return out;
  }

  const api = { STRIP_MIN_PX_PER_SEC, indexAt, around, stripVisible, stripItems };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LyricLines = api;
})(typeof window !== 'undefined' ? window : globalThis);
