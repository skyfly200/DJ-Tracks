"""BPM range settings and half/double-time folding, shared by the basic analysis and the re-fold step.

Beat trackers often lock onto half or double the real tempo. The estimate is folded (raw/2, raw, raw*2) into a
plausible window: the range chosen in the dashboard (bpm_settings.json), optionally narrowed by a per-genre window.
"""
import json, os, re

from dj_config import MUSIC_DIR as LIB
SETTINGS_PATH = os.path.join(LIB, 'bpm_settings.json')
DEFAULTS = {'min': 70, 'max': 180, 'genre_windows': True}
LIMITS = (30, 300)          # absolute bounds the dashboard accepts
MIN_SPAN = 20               # the range must be at least this wide

# BPM window per genre family (lo, hi), clipped to the chosen range
WINDOWS = {
    'House': (115, 132),
    'Techno & Trance': (120, 150),
    'Dubstep & Bass': (125, 155),
    'Hip-Hop': (80, 105),
    'Downtempo & Ambient': (70, 100),
    'Disco & Nu-disco': (110, 125),
    'Jazz': (80, 160),
    'R&B & Soul': (70, 100),
    'Pop': (95, 130),
    'Rock & Punk': (100, 180),
    'Folk & World': (80, 130),
    'Electronic (other)': (110, 140),
    'Unclassified': (70, 180),
}
RULES = [
    ('Hip-Hop', r'hip-?hop|\brap\b|boom bap|grime|drill'),
    ('Downtempo & Ambient', r'downtempo|ambient|trip-hop|lo-fi|chillwave|folktronica|chillout|organic'),
    ('Jazz', r'jazz|swing|bossa|standards|bebop'), ('Disco & Nu-disco', r'disco|italo'),
    ('Techno & Trance', r'techno|trance|minimal|hard dance'),
    ('Dubstep & Bass', r'dubstep|bass music|bass|riddim|glitch|drum & bass|dnb|trap'),
    ('House', r'house|garage|big room|tropical|moombahton'), ('R&B & Soul', r'soul|r&b|neo-soul'),
    ('Rock & Punk', r'rock|punk|metal|blues|psych rock|garage rock|indie rock'),
    ('Folk & World', r'folk|bluegrass|americana|samba|bolero|reggae|dancehall|calypso|latin|reggaeton|world|afro'),
    ('Pop', r'\bpop\b'),
]


def family_of(sub):
    s = (sub or '').lower()
    if not s or s in ('unclassified', 'na'):
        return 'Unclassified'
    for name, pat in RULES:
        if re.search(pat, s):
            return name
    return 'Electronic (other)'


def load_settings():
    s = dict(DEFAULTS)
    try:
        with open(SETTINGS_PATH, encoding='utf-8') as f:
            saved = json.load(f)
        for k in DEFAULTS:
            if k in saved:
                s[k] = saved[k]
    except Exception:
        pass
    return clean(s)


def clean(s):
    """Validate a settings dict. Raises ValueError with a message the dashboard can show."""
    try:
        lo, hi = float(s['min']), float(s['max'])
    except (TypeError, ValueError):
        raise ValueError('Enter the BPM range as two numbers')
    if not (LIMITS[0] <= lo <= LIMITS[1] and LIMITS[0] <= hi <= LIMITS[1]):
        raise ValueError(f'BPM must be between {LIMITS[0]} and {LIMITS[1]}')
    if hi - lo < MIN_SPAN:
        raise ValueError(f'The range must be at least {MIN_SPAN} BPM wide')
    return {'min': round(lo, 1), 'max': round(hi, 1), 'genre_windows': bool(s['genre_windows'])}


def save_settings(s):
    s = clean(s)
    with open(SETTINGS_PATH, 'w', encoding='utf-8') as f:
        json.dump(s, f, indent=1)
    return s


def window_for(family, s):
    """(lo, hi) a track of this genre family is folded into."""
    if s['genre_windows']:
        g_lo, g_hi = WINDOWS.get(family, WINDOWS['Unclassified'])
        lo, hi = max(g_lo, s['min']), min(g_hi, s['max'])
        if hi - lo >= 10:
            return lo, hi
    return s['min'], s['max']          # no genre window, or it does not overlap the chosen range


def fold(raw, lo, hi, bound=None):
    """Pick raw/2, raw or raw*2. `bound` = (min, max) is the chosen range and is a hard preference: candidates outside
    it are only used if none fit. Among the rest, inside [lo, hi] and nearest the middle wins, else nearest the window."""
    cands = [raw / 2, raw, raw * 2]
    if bound:
        allowed = [c for c in cands if bound[0] <= c <= bound[1]]
        cands = allowed or cands
    inside = [c for c in cands if lo <= c <= hi]
    centre = (lo + hi) / 2
    if inside:
        return min(inside, key=lambda c: abs(c - centre))

    def dist(c):
        target = lo if c < lo else hi
        return abs(c / target - 1) if c > 0 else 1e9
    return min(cands, key=dist)
