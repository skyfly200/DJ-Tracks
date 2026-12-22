"""Export subgenre_sample.csv + analysis files to music_data.js for the dashboard.

Merges: analysis.json (BPM, key, loudness), analysis_advanced.json (tonal balance, sections),
analysis_instruments.json (YAMNet instrument tags), analysis_metadata.json (release date, artist location, influences).
Missing analysis files are fine: their fields are just null.
"""
import csv, json, os, time
from mutagen import File as MutaFile

import re
from lrc_utils import parse_lrc

# Ordered: first match wins. Maps a subgenre label to a broader family.
FAMILY_RULES = [
    ('Hip-Hop', r'hip-?hop|\brap\b|boom bap|grime|drill'),
    ('Downtempo & Ambient', r'downtempo|ambient|trip-hop|lo-fi|chillwave|folktronica|chillout|organic'),
    ('Jazz', r'jazz|swing|bossa|standards|bebop'),
    ('Disco & Nu-disco', r'disco|italo'),
    ('Techno & Trance', r'techno|trance|minimal|hard dance'),
    ('Dubstep & Bass', r'dubstep|bass music|bass|riddim|glitch|drum & bass|dnb|trap'),
    ('House', r'house|garage|big room|tropical|moombahton'),
    ('R&B & Soul', r'soul|r&b|neo-soul'),
    ('Rock & Punk', r'rock|punk|metal|blues|psych rock|garage rock|indie rock'),
    ('Folk & World', r'folk|bluegrass|americana|samba|bolero|reggae|dancehall|calypso|latin|reggaeton|world|afro'),
    ('Pop', r'\bpop\b'),
]

def family_of(sub):
    s = (sub or '').lower()
    if not s or s == 'unclassified':
        return 'Unclassified'
    for name, pat in FAMILY_RULES:
        if re.search(pat, s):
            return name
    return 'Electronic (other)'

def main_style(sub):
    """Primary style = text before the first ' / ' (e.g. 'Deep house / melodic house' -> 'Deep house')."""
    s = (sub or '').strip()
    return s.split(' / ')[0].strip() if s and s != 'Unclassified' else 'Unclassified'
MUSIC_DIR = r'E:\DJ Library\DJ Tracks'

def load(name):
    p = os.path.join(MUSIC_DIR, name)
    return json.load(open(p, encoding='utf-8')) if os.path.exists(p) else {}

rows = list(csv.DictReader(open(os.path.join(MUSIC_DIR, 'subgenre_sample.csv'), encoding='utf-8-sig')))
basic = load('analysis.json')
adv = load('analysis_advanced.json')
instr = load('analysis_instruments.json')
meta = load('analysis_metadata.json')
wave = load('analysis_waveform.json')
track_meta = load('track_metadata.json')
similar_all = load('similar_songs.json')
beats_all = load('analysis_beats.json')
meta_tracks = meta.get('tracks', {})
meta_artists = meta.get('artists', {})

# Camelot (Open Key) wheel: musical key -> code, and mix-compatible codes
CAMELOT_MAJOR = {'C': '8B', 'G': '9B', 'D': '10B', 'A': '11B', 'E': '12B', 'B': '1B', 'F#': '2B', 'C#': '3B',
                 'G#': '4B', 'D#': '5B', 'A#': '6B', 'F': '7B'}
CAMELOT_MINOR = {'G#': '1A', 'D#': '2A', 'A#': '3A', 'F': '4A', 'C': '5A', 'G': '6A', 'D': '7A', 'A': '8A',
                 'E': '9A', 'B': '10A', 'F#': '11A', 'C#': '12A'}

def camelot_of(key):
    if not key or ' ' not in key:
        return None
    name, _, mode = key.partition(' ')
    table = CAMELOT_MINOR if mode == 'minor' else CAMELOT_MAJOR
    return table.get(name)

def compatible_of(code):
    """Same key, relative major/minor, and one step up or down the wheel (the usual harmonic mixes)."""
    if not code:
        return []
    n, letter = int(code[:-1]), code[-1]
    other = 'A' if letter == 'B' else 'B'
    up = f"{(n % 12) + 1}{letter}"
    down = f"{((n - 2) % 12) + 1}{letter}"
    return [code, f"{n}{other}", up, down]
def duration_of(path):
    try:
        f = MutaFile(path)
        return round(float(f.info.length), 1) if f and f.info else None
    except Exception:
        return None


tracks = []
for r in rows:
    f = r['File']
    b = basic.get(f, {})
    a = adv.get(f, {})
    m = meta_tracks.get(f, {})
    artist_key = m.get('artist')
    ar = meta_artists.get(artist_key, {}) if artist_key else {}
    tracks.append({
        'no': int(r['#']), 'file': f, 'track': r['Track'], 'artist': r['Artist'],
        'taggedGenre': r['Tagged genre'], 'subgenre': r['Subgenre'], 'confidence': r['Confidence'],
        'bpm': b.get('bpm'), 'key': b.get('key'), 'loudness': b.get('loudness'),
        'tonal': a.get('tonal_balance'), 'sections': a.get('sections'),
        'instruments': instr.get(f) if isinstance(instr.get(f), list) else None,
        'releaseDate': m.get('release_date'),
        'artistCountry': ar.get('country'), 'artistArea': ar.get('area'),
        'influences': ar.get('influences') or [],
        'mbGenres': m.get('genres') or ar.get('genres') or [], 'countrySource': ar.get('country_source'),
        'family': family_of(r['Subgenre']), 'style': main_style(r['Subgenre']),
        'duration': duration_of(os.path.join(MUSIC_DIR, f)),
        'fields': track_meta.get(f),
        'similar': similar_all.get(f) or [],
        'camelot': camelot_of(b.get('key')),
        'compatible': compatible_of(camelot_of(b.get('key'))),
    })
# library map position, sound vector and lyric layers (each optional: missing files just leave the fields out)
embed = load('embedding.json')
lyric_feats = load('lyrics_features.json')
lyric_raw = load('analysis_lyrics.json')
art_raw = load('analysis_art.json')
for t in tracks:
    e = embed.get(t['file'])
    if e:
        t['xy'], t['tim'] = e['xy'], e['tim']
        if e.get('xyz'):
            t['xyz'] = e['xyz']
    lf = lyric_feats.get(t['file'])
    if lf:
        t['kw'] = lf.get('kw') or []
        if lf.get('vec'):
            t['lyr'] = lf['vec']
    ar_ = art_raw.get(t['file'])
    if isinstance(ar_, dict) and ar_.get('thumb'):
        t['art'] = ar_['thumb']
        t['artKind'] = ar_.get('art')
    lr = lyric_raw.get(t['file'])
    if isinstance(lr, dict):
        t['lyricsState'] = 'text' if (lr.get('text') or '').strip() else ('instrumental' if lr.get('instrumental') else 'none')

# per-track heavy data (waveform peaks, beat grid) goes to tracks_data/<no>.json, loaded when a deck picks the track
td_dir = os.path.join(MUSIC_DIR, 'tracks_data')
os.makedirs(td_dir, exist_ok=True)
for t in tracks:
    f = t['file']
    lrc = parse_lrc((lyric_raw.get(f) or {}).get('lrc')) if isinstance(lyric_raw.get(f), dict) else []
    w = wave.get(f) if isinstance(wave.get(f), dict) and 'peaks' in wave.get(f, {}) else None
    b = beats_all.get(f) or []
    if w or b or lrc:
        td_path = os.path.join(td_dir, str(t['no']) + '.json')
        with open(td_path + '.%d.tmp' % os.getpid(), 'w', encoding='utf-8') as fh:
            json.dump({'peaks': w['peaks'] if w else None, 'bands': (w.get('bands') if w else None) or [], 'beats': b, **({'lrc': lrc} if lrc else {})}, fh, separators=(',', ':'))
        os.replace(td_path + '.%d.tmp' % os.getpid(), td_path)
out = os.path.join(MUSIC_DIR, 'music_data.js')
tmp_out = out + '.%d.tmp' % os.getpid()     # write beside it, then swap in: overlapping exports can never tear the file
with open(tmp_out, 'w', encoding='utf-8') as fh:
    fh.write('window.MUSIC_DATA = ' + json.dumps({'tracks': tracks,
        'hasAnalysis': bool(basic), 'hasAdvanced': bool(adv), 'hasInstruments': bool(instr), 'hasMetadata': bool(meta_tracks), 'hasEmbedding': bool(embed), 'hasLyrics': any(t.get('lyricsState') == 'text' for t in tracks),
        'generated': time.time()},
        ensure_ascii=False) + ';\n')
os.replace(tmp_out, out)
print('tracks', len(tracks), 'basic', len(basic), 'advanced', len(adv), 'instruments', len(instr), 'metadata', len(meta_tracks), '->', out)









