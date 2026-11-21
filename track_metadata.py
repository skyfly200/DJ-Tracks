"""Build structured track metadata and optionally write it to ID3 tags.

Fields (per track):
  genre       one broad bucket (family), e.g. "House"                       -> ID3 TCON
  subgenres   list of styles from the subgenre label                        -> TXXX:SUBGENRE
  moods       list of rule-based mood/vibe words from the analysis          -> TXXX:MOOD
  descriptors list of tags: BPM, key, vocals, instruments, production       -> TXXX:DESCRIPTOR

Moods and descriptors are heuristics from loudness, key mode, tempo, tonal balance and YAMNet tags.
Usage:
    python track_metadata.py                 # build track_metadata.json only
    python track_metadata.py --write         # also rewrite the tags on each mp3
"""
import argparse, csv, json, os, re
from mutagen.id3 import ID3, TCON, TXXX, ID3NoHeaderError

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'track_metadata.json')
BACKUP_PATH = os.path.join(MUSIC_DIR, 'tag_backup_v2.json')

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


def genre_of(sub):
    s = (sub or '').lower()
    if not s or s == 'unclassified':
        return 'Unclassified'
    for name, pat in FAMILY_RULES:
        if re.search(pat, s):
            return name
    return 'Electronic'


def subgenres_of(sub):
    if not sub or sub == 'Unclassified':
        return []
    parts = [p.strip() for p in sub.split(' / ') if p.strip()]
    seen, out = set(), []
    for p in parts:
        k = p.lower()
        if k not in seen:
            seen.add(k)
            out.append(p[:1].upper() + p[1:])
    return out


def moods_of(basic, tonal, instruments):
    m = []
    loud = basic.get('loudness')
    if loud is not None:
        if loud >= -12:
            m.append('Energetic')
        elif loud <= -17:
            m.append('Mellow')
    key = basic.get('key') or ''
    if key.endswith('minor'):
        m.append('Dark')
    elif key.endswith('major'):
        m.append('Uplifting')
    bpm = basic.get('bpm')
    if bpm:
        if bpm >= 124:
            m.append('Driving')
        elif bpm < 100:
            m.append('Laid-back')
    if tonal:
        if tonal.get('air', 0) + tonal.get('upper_mid', 0) >= 20:
            m.append('Bright')
        if tonal.get('sub', 0) + tonal.get('bass', 0) >= 55:
            m.append('Heavy')
    labels = {i['label'] for i in instruments}
    if labels & {'Singing', 'Female singing', 'Male singing', 'Choir'}:
        m.append('Vocal')
    if not labels & {'Singing', 'Female singing', 'Male singing', 'Rapping', 'Speech'} and instruments:
        m.append('Instrumental')
    return m


def descriptors_of(basic, instruments):
    d = []
    if basic.get('bpm'):
        d.append(f"{round(basic['bpm'])} BPM")
    if basic.get('key'):
        d.append(basic['key'])
    labels = [i['label'] for i in instruments]
    if 'Female singing' in labels:
        d.append('Female Vocals')
    elif 'Male singing' in labels:
        d.append('Male Vocals')
    elif 'Singing' in labels:
        d.append('Vocals')
    if 'Rapping' in labels:
        d.append('Rap Vocals')
    mapping = {'Synthesizer': 'Analog Synth', 'Drum machine': 'Drum Machine', 'Drum kit': 'Live Drums',
               'Piano': 'Piano', 'Electric piano': 'Electric Piano', 'Acoustic guitar': 'Acoustic Guitar',
               'Electric guitar': 'Electric Guitar', 'Bass guitar': 'Bass Guitar', 'Saxophone': 'Saxophone',
               'Trumpet': 'Trumpet', 'Violin, fiddle': 'Strings', 'Cello': 'Strings', 'Sampler': 'Sampler'}
    for lab in labels:
        if lab in mapping and mapping[lab] not in d:
            d.append(mapping[lab])
    return d[:10]


def build():
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    basic = json.load(open(os.path.join(MUSIC_DIR, 'analysis.json'), encoding='utf-8'))
    adv = json.load(open(os.path.join(MUSIC_DIR, 'analysis_advanced.json'), encoding='utf-8')) if os.path.exists(os.path.join(MUSIC_DIR, 'analysis_advanced.json')) else {}
    ins = json.load(open(os.path.join(MUSIC_DIR, 'analysis_instruments.json'), encoding='utf-8')) if os.path.exists(os.path.join(MUSIC_DIR, 'analysis_instruments.json')) else {}
    out = {}
    for r in rows:
        f = r['File']
        sub = r['Subgenre']
        b = basic.get(f, {}) if isinstance(basic.get(f), dict) else {}
        t = (adv.get(f) or {}).get('tonal_balance') if isinstance(adv.get(f), dict) else None
        i = ins.get(f) if isinstance(ins.get(f), list) else []
        out[f] = {
            'genre': genre_of(sub),
            'subgenres': subgenres_of(sub),
            'moods': moods_of(b, t, i),
            'descriptors': descriptors_of(b, i),
        }
    return out


def write_tags(path, meta):
    try:
        tags = ID3(path)
    except ID3NoHeaderError:
        tags = ID3()
    old = str(tags['TCON'].text[0]) if 'TCON' in tags else ''
    for key in ('TCON', 'TXXX:SUBGENRE', 'TXXX:MOOD', 'TXXX:DESCRIPTOR'):
        tags.delall(key)
    tags.add(TCON(encoding=3, text=[meta['genre']]))
    if meta['subgenres']:
        tags.add(TXXX(encoding=3, desc='SUBGENRE', text=meta['subgenres']))
    if meta['moods']:
        tags.add(TXXX(encoding=3, desc='MOOD', text=meta['moods']))
    if meta['descriptors']:
        tags.add(TXXX(encoding=3, desc='DESCRIPTOR', text=meta['descriptors']))
    tags.save(path, v2_version=3)
    return old


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--write', action='store_true')
    args = ap.parse_args()
    meta = build()
    with open(OUT_PATH, 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print(f"built metadata for {len(meta)} tracks -> {OUT_PATH}")
    if not args.write:
        print('(tags not written; run with --write)')
        return
    backup, done, errors = {}, 0, 0
    for name, m in meta.items():
        p = os.path.join(MUSIC_DIR, name)
        if not name.lower().endswith('.mp3') or not os.path.exists(p) or m['genre'] == 'Unclassified':
            continue
        try:
            backup[name] = write_tags(p, m)
            done += 1
        except Exception as e:
            errors += 1
            print(f"tag error {name}: {e}")
    with open(BACKUP_PATH, 'w', encoding='utf-8') as f:
        json.dump(backup, f, ensure_ascii=False, indent=1)
    print(f"tags written: {done}  errors: {errors}  backup: {BACKUP_PATH}")


if __name__ == '__main__':
    main()
