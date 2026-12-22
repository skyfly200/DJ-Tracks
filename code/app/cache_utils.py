"""Shared cache rules for the analysis scripts.

A cached entry only counts as done when it is *complete*. Entries that failed (an {'error': ...} record, an empty
list) or that are missing required fields are retried on the next run, up to MAX_ATTEMPTS times so a track that can
never be analysed does not loop forever. `--refresh` ignores the cache and redoes every track, keeping the old
result for any track whose new run fails.

Attempt counts live in analysis_attempts.json beside the caches.
"""
import json, os

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
ATTEMPTS_PATH = os.path.join(MUSIC_DIR, 'analysis_attempts.json')
MAX_ATTEMPTS = 3


def _dict_ok(v):
    return isinstance(v, dict) and 'error' not in v


def ok_basic(v):
    return _dict_ok(v) and bool(v.get('bpm')) and bool(v.get('key')) and v.get('loudness') is not None


def ok_advanced(v):
    return _dict_ok(v) and bool(v.get('tonal_balance')) and bool(v.get('sections'))


def ok_instruments(v):
    return isinstance(v, list) and len(v) > 0


def ok_waveform(v):
    return _dict_ok(v) and len(v.get('peaks') or []) >= 50 and bool(v.get('bands'))


def ok_beats(v):
    return isinstance(v, list) and len(v) >= 8


METADATA_VERSION = 2   # bump when analyze_metadata.py learns to fill more fields: older entries get looked up once more (values kept)


def ok_metadata(v):
    return _dict_ok(v) and v.get('v', 0) >= METADATA_VERSION and bool(v.get('release_date') or v.get('matched_title'))


def ok_lyrics(v):
    # lyrics found, or confirmed instrumental. 'not found' stays incomplete so it is retried a few times.
    if not _dict_ok(v) or not (bool((v.get('text') or '').strip()) or bool(v.get('instrumental'))):
        return False
    # LRCLIB entries that have synced lyrics but were saved before the time stamps were kept get fetched once more
    return not (v.get('source') == 'lrclib' and v.get('synced') and v.get('lrcv', 0) < 1)


def ok_art(v):
    # a picture is embedded (or a video thumbnail was deliberately kept). 'none' stays incomplete so it is retried a few times.
    return _dict_ok(v) and v.get('art') in ('cover', 'thumbnail')


# cache file -> (entries live at this key or at the top level, validator)
VALIDATORS = {
    'analysis.json': (None, ok_basic),
    'analysis_advanced.json': (None, ok_advanced),
    'analysis_instruments.json': (None, ok_instruments),
    'analysis_waveform.json': (None, ok_waveform),
    'analysis_beats.json': (None, ok_beats),
    'analysis_lyrics.json': (None, ok_lyrics),
    'analysis_art.json': (None, ok_art),
    'analysis_metadata.json': ('tracks', ok_metadata),
}


def _load_attempts():
    try:
        with open(ATTEMPTS_PATH, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


class Cache:
    def __init__(self, filename):
        self.filename = filename
        self.valid = VALIDATORS[filename][1]
        self.all_attempts = _load_attempts()
        self.attempts = self.all_attempts.setdefault(filename, {})

    def is_complete(self, entry):
        return self.valid(entry)

    def pending(self, files, results, exists=lambda n: True, refresh=False):
        """Files that still need work: never processed, or incomplete with attempts left, or everything on refresh."""
        out = []
        for n in files:
            if not exists(n):
                continue
            if refresh or n not in results:
                out.append(n)
            elif not self.valid(results[n]) and self.attempts.get(n, 0) < MAX_ATTEMPTS:
                out.append(n)
        return out

    def complete_count(self, files, results):
        return sum(1 for n in files if n in results and self.valid(results[n]))

    def update(self, results, name, new):
        """Store a fresh result. A failed run never replaces an older complete result."""
        if self.valid(new):
            results[name] = new
            self.attempts.pop(name, None)
        else:
            if name not in results or not self.valid(results[name]):
                results[name] = new
            self.attempts[name] = self.attempts.get(name, 0) + 1

    def save(self):
        try:
            with open(ATTEMPTS_PATH, 'w', encoding='utf-8') as f:
                json.dump(self.all_attempts, f, indent=1)
        except OSError:
            pass


def entries_of(filename, data):
    """The per-track entries inside a loaded cache file."""
    key = VALIDATORS[filename][0]
    return data.get(key, {}) if key and isinstance(data, dict) else data


def cache_stats(filename, data, expected_files=None):
    """(entries, complete, incomplete) for the dashboard. `expected_files` also counts tracks never processed."""
    entries = entries_of(filename, data)
    valid = VALIDATORS[filename][1]
    complete = sum(1 for v in entries.values() if valid(v))
    attempts = _load_attempts().get(filename, {})
    gave_up = sum(1 for n, v in entries.items() if not valid(v) and attempts.get(n, 0) >= MAX_ATTEMPTS)
    return {'entries': len(entries), 'complete': complete, 'incomplete': len(entries) - complete, 'gaveUp': gave_up,
            'missing': max(0, len(expected_files) - len([n for n in expected_files if n in entries])) if expected_files else 0}
