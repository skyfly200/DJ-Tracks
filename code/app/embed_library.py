"""Place every track in a 2-D map of the library, and compute the sound vectors the Next track page matches on.

Reads the analyses and writes embedding.json: {file: {"xy": [x, y], "xyz": [x, y, z], "tim": [sound vector]}}, merged into music_data.js by the
export.
  xy   t-SNE of tempo, loudness, tonal balance, instruments and mode (about 40 numbers per track): tracks that sound alike land
       close together. Genre labels are deliberately not used, so the map is an independent check on them.
  xyz  the same with 3 components, for the 3-D view of the map
  tim  the timbre part only (tonal balance, brightness, instruments), standardised, for "sounds like" matching

Usage:  python embed_library.py
"""
import csv, json, os

import numpy as np
from sklearn.manifold import TSNE

import infer_genres as G

MUSIC_DIR = G.MUSIC_DIR
OUT_PATH = os.path.join(MUSIC_DIR, 'embedding.json')


def main():
    with open(G.CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    X, ok = G.feature_matrix(rows)
    idx = [i for i, good in enumerate(ok) if good]
    print(f'[1/3] {len(idx)} of {len(rows)} tracks have the analysis needed', flush=True)
    if len(idx) < 10:
        print('not enough analysed tracks for a map yet')
        return
    pts = X[idx]
    xy = TSNE(n_components=2, perplexity=min(30, max(5, len(idx) // 4)), init='pca', learning_rate='auto', random_state=0).fit_transform(pts)
    xy = (xy - xy.mean(axis=0)) / (xy.std(axis=0) + 1e-9)
    # a second, 3-component run gives the map its depth axis; the 2-D positions above stay exactly as they were
    xyz = TSNE(n_components=3, perplexity=min(30, max(5, len(idx) // 4)), init='pca', learning_rate='auto', random_state=0).fit_transform(pts)
    xyz = (xyz - xyz.mean(axis=0)) / (xyz.std(axis=0) + 1e-9)
    print('[2/3] projected to 2-D and 3-D', flush=True)

    # timbre: columns after tempo (0) and loudness (1): tonal 6, centroid, flatness, instruments..., stops before the mode column
    tim = pts[:, 2:-1]
    out = {}
    for n, i in enumerate(idx):
        out[rows[i]['File']] = {'xy': [round(float(xy[n, 0]), 3), round(float(xy[n, 1]), 3)],
                                'xyz': [round(float(v), 3) for v in xyz[n]],
                                'tim': [round(float(v), 2) for v in tim[n]]}
    tmp = OUT_PATH + '.%d.tmp' % os.getpid()
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f, separators=(',', ':'))
    os.replace(tmp, OUT_PATH)
    print(f'[3/3] wrote {len(out)} positions to {OUT_PATH}', flush=True)


if __name__ == '__main__':
    main()
