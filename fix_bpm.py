"""Fold BPM into a per-genre window (Rekordbox-style), using the stored raw estimates.

For each track: candidates = raw/2, raw, raw*2. Pick the candidate inside the genre window that is
closest to the window centre. If none fall inside, pick the candidate nearest to the window.
Writes analysis.json entries: bpm (folded), bpm_raw (original estimate), bpm_window (lo, hi), genre.
Usage:  python fix_bpm.py          # re-fold every track from its raw estimate
"""
import csv, json, os, re

from dj_config import MUSIC_DIR as LIB
BASIC = os.path.join(LIB, 'analysis.json')
CSV_PATH = os.path.join(LIB, 'subgenre_sample.csv')

# BPM window per genre family (lo, hi)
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
    ('Hip-Hop', r'hip-?hop|\brap\b|boom bap|grime|drill'), ('Downtempo & Ambient', r'downtempo|ambient|trip-hop|lo-fi|chillwave|folktronica|chillout|organic'),
    ('Jazz', r'jazz|swing|bossa|standards|bebop'), ('Disco & Nu-disco', r'disco|italo'),
    ('Techno & Trance', r'techno|trance|minimal|hard dance'), ('Dubstep & Bass', r'dubstep|bass music|bass|riddim|glitch|drum & bass|dnb|trap'),
    ('House', r'house|garage|big room|tropical|moombahton'), ('R&B & Soul', r'soul|r&b|neo-soul'),
    ('Rock & Punk', r'rock|punk|metal|blues|psych rock|garage rock|indie rock'),
    ('Folk & World', r'folk|bluegrass|americana|samba|bolero|reggae|dancehall|calypso|latin|reggaeton|world|afro'), ('Pop', r'\bpop\b'),
]


def family_of(sub):
    s = (sub or '').lower()
    if not s or s == 'unclassified':
        return 'Unclassified'
    for name, pat in RULES:
        if re.search(pat, s):
            return name
    return 'Electronic (other)'


def fold(raw, lo, hi):
    cands = [raw / 2, raw, raw * 2]
    inside = [c for c in cands if lo <= c <= hi]
    centre = (lo + hi) / 2
    if inside:
        return min(inside, key=lambda c: abs(c - centre))
    # nothing inside: nearest in log terms to the window
    def dist(c):
        target = lo if c < lo else hi
        return abs(c / target - 1) if c > 0 else 1e9
    return min(cands, key=dist)


def main():
    rows = list(csv.DictReader(open(CSV_PATH, encoding='utf-8-sig')))
    fam = {r['File']: family_of(r['Subgenre']) for r in rows}
    data = json.load(open(BASIC, encoding='utf-8'))
    changed = 0
    for name, v in data.items():
        if not isinstance(v, dict) or not v.get('bpm'):
            continue
        raw = v.get('bpm_raw', v['bpm'])
        g = fam.get(name, 'Unclassified')
        lo, hi = WINDOWS.get(g, WINDOWS['Unclassified'])
        new = round(fold(raw, lo, hi), 1)
        if abs(new - v['bpm']) > 0.05:
            changed += 1
        v.update({'bpm': new, 'bpm_raw': round(raw, 1), 'bpm_window': [lo, hi], 'genre': g})
    json.dump(data, open(BASIC, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f'folded {len(data)} tracks by genre window; BPM changed on {changed}')


if __name__ == '__main__':
    main()
