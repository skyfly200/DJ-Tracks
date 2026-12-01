"""Turn the fetched lyrics into a search index and a matching layer.

Reads analysis_lyrics.json and writes:
  lyrics_data.js        window.LYRICS_DATA = {"<track no>": "lyrics"}   loaded on demand by the dashboard for lyric search
  lyrics_features.json  {file: {"vec": [24 topic numbers], "kw": [top keywords]}}   merged into music_data.js by the export

The topic vector comes from TF-IDF over the lyrics reduced with SVD. Songs about similar things end up close together,
which the Next track page uses as the "Lyrics" layer. Keywords are the words that set a song's lyrics apart.

Usage:  python lyrics_index.py
"""
import csv, json, os

import numpy as np
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS, TfidfVectorizer

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
DIMS = 24
MIN_CHARS = 40
KEYWORDS = 8
# words that carry no meaning in songs
EXTRA_STOP = {'oh', 'ooh', 'yeah', 'yea', 'ya', 'la', 'na', 'da', 'uh', 'huh', 'hey', 'ah', 'mmm', 'gonna', 'wanna', 'gotta', 'cause',
              'like', 'got', 'just', 'know', 'let', 'say', 'said', 'come', 'get', 'make', 'baby', 'chorus', 'verse', 'intro', 'outro', 'hook',
              'bridge', 'repeat', 'don', 'ain', 've', 'll', 're', 'doo', 'woah', 'whoa', 'ha', 'hmm', 'ay', 'ey'}


def atomic_write(path, text):
    tmp = path + '.%d.tmp' % os.getpid()
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp, path)


def main():
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    lyr = json.load(open(os.path.join(MUSIC_DIR, 'analysis_lyrics.json'), encoding='utf-8')) if os.path.exists(
        os.path.join(MUSIC_DIR, 'analysis_lyrics.json')) else {}

    texts, names, instrumental = {}, [], []
    for r in rows:
        v = lyr.get(r['File'])
        if not isinstance(v, dict):
            continue
        text = (v.get('text') or '').strip()
        if len(text) >= MIN_CHARS:
            texts[r['#']] = text
            names.append(r)
        elif v.get('instrumental'):
            instrumental.append(r)
    print(f'[1/3] {len(texts)} tracks with lyrics, {len(instrumental)} instrumental', flush=True)

    # lyrics for search. One file, loaded only when the dashboard needs it.
    atomic_write(os.path.join(MUSIC_DIR, 'lyrics_data.js'),
                 'window.LYRICS_DATA = ' + json.dumps(texts, ensure_ascii=False, separators=(',', ':')) + ';\n')

    feats = {}
    if len(names) >= 10:
        docs = [texts[r['#']] for r in names]
        vec = TfidfVectorizer(lowercase=True, stop_words=sorted(set(ENGLISH_STOP_WORDS) | EXTRA_STOP), token_pattern=r"(?u)\b[^\W\d_]{3,}\b",
                              min_df=2, max_df=0.4, sublinear_tf=True)
        X = vec.fit_transform(docs)
        print(f'[2/3] vocabulary {X.shape[1]} words', flush=True)
        k = max(2, min(DIMS, X.shape[0] - 1, X.shape[1] - 1))
        Z = TruncatedSVD(n_components=k, random_state=0).fit_transform(X)
        Z /= (np.linalg.norm(Z, axis=1, keepdims=True) + 1e-9)
        terms = np.array(vec.get_feature_names_out())
        for i, r in enumerate(names):
            row = X[i].toarray()[0]
            top = row.argsort()[::-1][:KEYWORDS]
            feats[r['File']] = {'vec': [round(float(x), 3) for x in Z[i]], 'kw': [str(terms[j]) for j in top if row[j] > 0]}
    else:
        print('[2/3] not enough lyrics yet for a topic model', flush=True)
    for r in instrumental:
        feats[r['File']] = {'vec': None, 'kw': ['instrumental']}
    atomic_write(os.path.join(MUSIC_DIR, 'lyrics_features.json'), json.dumps(feats, ensure_ascii=False, separators=(',', ':')))
    print(f'[3/3] wrote the lyric index for {len(feats)} tracks', flush=True)


if __name__ == '__main__':
    main()
