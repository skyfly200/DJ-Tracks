"""Similar songs: build a feature vector per track and find nearest neighbours with Faiss (Meta).

Features: BPM, loudness, tonal balance, spectral centroid/flatness, instrument tags, family, key.
Writes similar_songs.json: {file: [{file, distance}, ...]} with the 10 nearest tracks.
Usage:  python similar.py
"""
import csv, json, os
from collections import Counter
import numpy as np
import faiss

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'similar_songs.json')
K = 10
TONAL = ['sub', 'bass', 'low_mid', 'mid', 'upper_mid', 'air']
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
FAMILIES = ['House', 'Hip-Hop', 'Dubstep & Bass', 'Downtempo & Ambient', 'Disco & Nu-disco', 'Jazz',
            'R&B & Soul', 'Electronic (other)', 'Pop', 'Techno & Trance', 'Rock & Punk', 'Folk & World', 'Unclassified']


def load(name):
    p = os.path.join(MUSIC_DIR, name)
    return json.load(open(p, encoding='utf-8')) if os.path.exists(p) else {}


def family_of_row(sub):
    import re
    rules = [('Hip-Hop', r'hip-?hop|\brap\b|boom bap|grime|drill'), ('Downtempo & Ambient', r'downtempo|ambient|trip-hop|lo-fi|chillwave|folktronica|chillout|organic'),
             ('Jazz', r'jazz|swing|bossa|standards|bebop'), ('Disco & Nu-disco', r'disco|italo'),
             ('Techno & Trance', r'techno|trance|minimal|hard dance'), ('Dubstep & Bass', r'dubstep|bass music|bass|riddim|glitch|drum & bass|dnb|trap'),
             ('House', r'house|garage|big room|tropical|moombahton'), ('R&B & Soul', r'soul|r&b|neo-soul'),
             ('Rock & Punk', r'rock|punk|metal|blues|psych rock|garage rock|indie rock'),
             ('Folk & World', r'folk|bluegrass|americana|samba|bolero|reggae|dancehall|calypso|latin|reggaeton|world|afro'), ('Pop', r'\bpop\b')]
    s = (sub or '').lower()
    if not s or s == 'unclassified':
        return 'Unclassified'
    for name, pat in rules:
        if re.search(pat, s):
            return name
    return 'Electronic (other)'


def main():
    rows = list(csv.DictReader(open(CSV_PATH, encoding='utf-8-sig')))
    basic = load('analysis.json')
    adv = load('analysis_advanced.json')
    ins = load('analysis_instruments.json')

    files = [r['File'] for r in rows]
    # instrument vocabulary: the 30 most common labels
    cnt = Counter(i['label'] for f in files for i in (ins.get(f) or []) if isinstance(ins.get(f), list))
    vocab = [k for k, _ in cnt.most_common(30)]

    numeric, rows_num, names = [], [], []
    for r in rows:
        f = r['File']
        b = basic.get(f) if isinstance(basic.get(f), dict) else {}
        a = adv.get(f) if isinstance(adv.get(f), dict) else {}
        t = a.get('tonal_balance') or {}
        vec_num = [b.get('bpm'), b.get('loudness'), t.get('centroid_hz'), t.get('flatness')] + [t.get(k) for k in TONAL]
        numeric.append(vec_num)
        names.append(f)
    num = np.array([[np.nan if v is None else float(v) for v in row] for row in numeric], dtype=np.float32)
    # impute missing with column median, then z-score
    med = np.nanmedian(num, axis=0)
    inds = np.where(np.isnan(num))
    num[inds] = np.take(med, inds[1])
    mu, sd = num.mean(axis=0), num.std(axis=0) + 1e-6
    num = (num - mu) / sd

    fam = np.zeros((len(files), len(FAMILIES)), dtype=np.float32)
    key = np.zeros((len(files), 25), dtype=np.float32)   # 12 pitch classes + 12 minor flags + 1 unknown
    inst = np.zeros((len(files), len(vocab)), dtype=np.float32)
    for n, r in enumerate(rows):
        fam[n, FAMILIES.index(family_of_row(r['Subgenre']))] = 1.0
        k = (basic.get(r['File']) or {}).get('key') if isinstance(basic.get(r['File']), dict) else None
        if k:
            name, _, mode = k.partition(' ')
            if name in NOTES:
                key[n, NOTES.index(name)] = 1.0
                if mode == 'minor':
                    key[n, 12 + NOTES.index(name)] = 1.0
        else:
            key[n, 24] = 1.0
        for item in (ins.get(r['File']) or []) if isinstance(ins.get(r['File']), list) else []:
            if item['label'] in vocab:
                inst[n, vocab.index(item['label'])] = max(inst[n, vocab.index(item['label'])], float(item['score']) * 3)

    # weights: each block is scaled so no single group dominates
    X = np.hstack([
        num * (1.0 / np.sqrt(num.shape[1])),
        fam * 1.0,
        key * 0.4,
        inst * 0.6,
    ]).astype(np.float32)
    X = np.ascontiguousarray(X)

    d = X.shape[1]
    index = faiss.IndexHNSWFlat(d, 32)
    index.hnsw.efConstruction = 80
    index.add(X)
    index.hnsw.efSearch = 64
    D, I = index.search(X, K + 1)

    out = {}
    for n, f in enumerate(files):
        nbrs = []
        for dist, j in zip(D[n], I[n]):
            if j < 0 or j == n:
                continue
            nbrs.append({'file': files[j], 'distance': round(float(dist), 3)})
            if len(nbrs) == K:
                break
        out[f] = nbrs
    with open(OUT_PATH, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
    print(f"indexed {len(files)} tracks, dim {d}; wrote {OUT_PATH}")


if __name__ == '__main__':
    main()
