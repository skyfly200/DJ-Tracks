"""Label tracks the tagger could not classify, from what the library already knows.

Tracks with no usable genre tag and no artist rule end up as 'Unclassified' in subgenre_sample.csv. This step infers
their subgenre two ways and combines them:
  1. artist: other labelled tracks by the same (primary) artist
  2. audio:  the nearest labelled tracks by BPM, loudness, tonal balance, instruments and key

Inferred rows get Confidence 'Inferred' and are re-evaluated on every run (so they improve as more tracks are
labelled), but real labels are never changed. Nothing is written to the mp3 tags.

Usage:
    python infer_genres.py             # label the Unclassified / Inferred rows
    python infer_genres.py --validate  # leave-one-out accuracy on already labelled tracks, writes nothing
    python infer_genres.py --dry-run   # show what would change
"""
import argparse, csv, json, math, os, re, shutil, sys
from collections import Counter, defaultdict

import numpy as np

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
UNLABELED = {'', 'Unclassified', 'NA'}
INFERRED = 'Inferred'
K = 12                 # audio neighbours that vote
ARTIST_WEIGHT = 2.0    # one same-artist labelled track counts like this many neighbours-worth of vote
MIN_SHARE = 0.45       # winning subgenre must hold at least this share of the vote
FAMILY_SHARE = 0.55    # otherwise the winning genre family must hold at least this share
MIN_MASS = 1.0         # and the total vote must be at least this strong
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
TONAL = ['sub', 'bass', 'low_mid', 'mid', 'upper_mid', 'air']


def load(name):
    p = os.path.join(MUSIC_DIR, name)
    try:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


def primary_artist(a):
    a = (a or '').lower()
    a = re.split(r',|&| feat\.?| ft\.?| x | with ', a)[0]
    return re.sub(r'[^a-z0-9 ]', '', a).strip()


def feature_matrix(rows):
    basic, adv, ins = load('analysis.json'), load('analysis_advanced.json'), load('analysis_instruments.json')
    vocab = [k for k, _ in Counter(i['label'] for f in ins.values() if isinstance(f, list) for i in f).most_common(24)]
    X, ok = [], []
    for r in rows:
        f = r['File']
        b = basic.get(f) if isinstance(basic.get(f), dict) else {}
        a = adv.get(f) if isinstance(adv.get(f), dict) else {}
        t = a.get('tonal_balance') or {}
        if not b.get('bpm') or not t:
            X.append(None); ok.append(False); continue
        bpm = float(b['bpm'])
        # tempo on a log scale so 70 and 140 are not treated as unrelated by a huge margin, but still differ
        vec = [math.log2(max(bpm, 40) / 100) * 1.5, float(b.get('loudness') or -14) / 6]
        vec += [float(t.get(k, 0)) / 20 for k in TONAL]
        vec += [float(t.get('centroid_hz', 0)) / 2500, float(t.get('flatness', 0)) * 10]
        scores = {i['label']: i['score'] for i in (ins.get(f) if isinstance(ins.get(f), list) else [])}
        vec += [float(scores.get(lab, 0)) * 4 for lab in vocab]
        key = b.get('key') or ''
        mode = 1.0 if 'minor' in key else 0.0
        vec.append(mode)
        X.append(vec); ok.append(True)
    good = np.array([x for x in X if x is not None], dtype=np.float32)
    mu, sd = good.mean(axis=0), good.std(axis=0) + 1e-6
    out = np.zeros((len(rows), good.shape[1]), dtype=np.float32)
    for i, x in enumerate(X):
        if x is not None:
            out[i] = (np.array(x, dtype=np.float32) - mu) / sd
    return out, ok


def vote(i, X, ok, labels, voters, artists, by_artist):
    """Weighted subgenre votes for row i from the audio neighbours and same-artist tracks. Returns Counter."""
    score = Counter()
    if ok[i]:
        cand = [j for j in voters if j != i and ok[j]]
        if cand:
            d = np.linalg.norm(X[cand] - X[i], axis=1)
            order = np.argsort(d)[:K]
            for o in order:
                score[labels[cand[o]]] += 1.0 / (0.5 + float(d[o]))
    if artists[i]:
        for j in by_artist.get(artists[i], []):
            if j != i:
                score[labels[j]] += ARTIST_WEIGHT
    return score


FAMILY_RULES = [
    ('Hip-Hop', r'hip-?hop|rap|boom bap|grime|drill'),
    ('Downtempo & Ambient', r'downtempo|ambient|trip-hop|lo-fi|chillwave|folktronica|chillout|organic'),
    ('Jazz', r'jazz|swing|bossa|standards|bebop'), ('Disco & Nu-disco', r'disco|italo'),
    ('Techno & Trance', r'techno|trance|minimal|hard dance'),
    ('Dubstep & Bass', r'dubstep|bass music|bass|riddim|glitch|drum & bass|dnb|trap'),
    ('House', r'house|garage|big room|tropical|moombahton'), ('R&B & Soul', r'soul|r&b|neo-soul'),
    ('Rock & Punk', r'rock|punk|metal|blues|psych rock|garage rock|indie rock'),
    ('Folk & World', r'folk|bluegrass|americana|samba|bolero|reggae|dancehall|calypso|latin|reggaeton|world|afro'),
    ('Pop', r'pop'),
]


def family_of(sub):
    # same grouping the dashboard export uses, so a family name as a subgenre maps back to that family
    s = (sub or '').lower()
    if not s or s in ('unclassified', 'na'):
        return 'Unclassified'
    for name, pat in FAMILY_RULES:
        if re.search(pat, s):
            return name
    return 'Electronic (other)'


def decide(score):
    """Returns (subgenre or None, share). Exact subgenre if the vote agrees; otherwise the winning family's name."""
    total = sum(score.values())
    if total < MIN_MASS:
        return None, 0.0
    sub, top = score.most_common(1)[0]
    if top / total >= MIN_SHARE:
        return sub, top / total
    fam = Counter()
    for k, v in score.items():
        fam[family_of(k)] += v
    f, ftop = fam.most_common(1)[0]
    if f != 'Unclassified' and ftop / total >= FAMILY_SHARE:
        return f, ftop / total
    return None, ftop / total


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--validate', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rd = csv.DictReader(f)
        fields = rd.fieldnames
        rows = list(rd)
    labels = [r['Subgenre'] for r in rows]
    artists = [primary_artist(r['Artist']) for r in rows]
    voters = [i for i, r in enumerate(rows) if labels[i] not in UNLABELED and r['Confidence'] != INFERRED]
    by_artist = defaultdict(list)
    for j in voters:
        if artists[j]:
            by_artist[artists[j]].append(j)
    X, ok = feature_matrix(rows)

    if args.validate:
        right = wrong = abstain = fam_right = 0
        for i in voters:
            sub, share = decide(vote(i, X, ok, labels, voters, artists, by_artist))
            if sub is None:
                abstain += 1
                continue
            if sub == labels[i]:
                right += 1
            else:
                wrong += 1
            if family_of(sub) == family_of(labels[i]):
                fam_right += 1
        n = len(voters)
        ans = right + wrong
        print(f'leave-one-out on {n} labelled tracks (each hidden in turn):')
        print(f'  answers {ans} ({ans / n:.0%}), abstains {abstain}')
        print(f'  genre family correct on {fam_right / max(1, ans):.0%} of answers; exact subgenre on {right / max(1, ans):.0%}')
        return

    targets = [i for i, r in enumerate(rows) if labels[i] in UNLABELED or r['Confidence'] == INFERRED]
    print(f'{len(targets)} track(s) to infer ({len(voters)} labelled tracks to learn from)', flush=True)
    changed = left = 0
    for n, i in enumerate(targets, 1):
        sub, share = decide(vote(i, X, ok, labels, voters, artists, by_artist))
        r = rows[i]
        if sub:
            r['Subgenre'], r['Confidence'] = sub, INFERRED
            changed += 1
            print(f"[{n}/{len(targets)}] {r['Artist'][:28]} - {r['Track'][:34]}  ->  {sub}  ({share:.0%})", flush=True)
        else:
            if r['Confidence'] == INFERRED:      # no longer supported: back to unlabelled
                r['Subgenre'], r['Confidence'] = 'Unclassified', 'None'
            left += 1
            print(f"[{n}/{len(targets)}] {r['Artist'][:28]} - {r['Track'][:34]}  ->  still unclassified", flush=True)

    if args.dry_run:
        print(f'dry run: would label {changed}, leave {left} unclassified')
        return
    bak = CSV_PATH + '.bak'
    if not os.path.exists(bak):
        shutil.copyfile(CSV_PATH, bak)
    tmp = CSV_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)
    os.replace(tmp, CSV_PATH)
    print(f'labelled {changed}, still unclassified {left}. Saved {CSV_PATH}')


if __name__ == '__main__':
    main()
