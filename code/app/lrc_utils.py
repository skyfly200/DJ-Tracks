"""Parse LRC (time-stamped lyrics) into [[seconds, text], ...] sorted by time. Used by the export to feed the deck waveforms."""
import re

STAMP = re.compile(r'\[(\d+):(\d+(?:[.:]\d+)?)\]')
OFFSET = re.compile(r'^\s*\[offset:\s*([+-]?\d+)\s*\]', re.I | re.M)


def _seconds(mm, ss):
    ss = ss.replace(':', '.')      # some files write [01:02:50]
    return int(mm) * 60 + float(ss)


def parse_lrc(text):
    """Return [[t, line], ...]. A line with several stamps repeats. Empty lines are kept (they mark an instrumental gap).
    Metadata tags such as [ar:...] are skipped; [offset:+n] (ms, positive = show earlier) is applied.
    Returns [] when there is no time stamp at all (plain, unsynced text)."""
    if not text:
        return []
    m = OFFSET.search(text)
    offset = int(m.group(1)) / 1000.0 if m else 0.0
    out = []
    for raw in text.splitlines():
        stamps = list(STAMP.finditer(raw))
        if not stamps:
            continue
        body = raw[stamps[-1].end():].strip()
        body = re.sub(r'<\d+:\d+(?:[.:]\d+)?>', '', body).strip()      # enhanced LRC word stamps
        for s in stamps:
            t = max(0.0, _seconds(s.group(1), s.group(2)) - offset)
            out.append([round(t, 2), body])
    out.sort(key=lambda p: p[0])
    return out
