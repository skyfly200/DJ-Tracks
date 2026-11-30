"""Precompute per-track waveform (peak envelope) and spectrum histogram for the player. Writes analysis_waveform.json (resumable).

Usage:
    python analyze_waveform.py --limit 2    # test
    python analyze_waveform.py              # all tracks
"""
import argparse, csv, json, os
from cache_utils import Cache
import numpy as np
import librosa

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis_waveform.json')
SR = 11025          # enough for display, keeps decode fast
PEAKS = 240         # waveform bars
BANDS = 24          # spectrum histogram bars


def waveform(path):
    y, sr = librosa.load(path, sr=SR, mono=True)
    if len(y) == 0:
        return {'peaks': [], 'bands': []}
    edges = np.linspace(0, len(y), PEAKS + 1).astype(int)
    peaks = [float(np.max(np.abs(y[a:b])) if b > a else 0.0) for a, b in zip(edges[:-1], edges[1:])]
    top = max(peaks) or 1.0
    peaks = [round(p / top, 3) for p in peaks]

    S = np.abs(librosa.stft(y, n_fft=2048)) ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    fmin, fmax = 30.0, sr / 2
    band_edges = np.geomspace(fmin, fmax, BANDS + 1)
    power = S.mean(axis=1)
    db = []
    for lo, hi in zip(band_edges[:-1], band_edges[1:]):
        m = (freqs >= lo) & (freqs < hi)
        db.append(float(10 * np.log10(power[m].sum() + 1e-12)) if m.any() else -120.0)
    db = np.array(db)
    lo_db, hi_db = db.min(), db.max()
    bands = [round(float((v - lo_db) / (hi_db - lo_db + 1e-9)), 3) for v in db]
    return {'peaks': peaks, 'bands': bands}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--refresh', action='store_true', help='redo every track, ignoring cached results')
    args = ap.parse_args()
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        files = [r['File'] for r in csv.DictReader(f)]
    results = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    cache = Cache('analysis_waveform.json')
    pending = cache.pending(files, results, lambda n: os.path.exists(os.path.join(MUSIC_DIR, n)), args.refresh)
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to process ({cache.complete_count(files, results)} already complete)" + (" [refresh]" if args.refresh else ""), flush=True)
    for i, name in enumerate(pending, 1):
        try:
            cache.update(results, name, waveform(os.path.join(MUSIC_DIR, name)))
            print(f"[{i}/{len(pending)}] {name[:55]}", flush=True)
        except Exception as e:
            cache.update(results, name, {'error': str(e)[:200]})
            print(f"[{i}/{len(pending)}] ERROR {name[:55]}: {e}", flush=True)
        if i % 10 == 0 or i == len(pending):
            with open(OUT_PATH, 'w', encoding='utf-8') as f:
                json.dump(results, f)
            cache.save()
    print('saved', OUT_PATH, flush=True)


if __name__ == '__main__':
    main()
