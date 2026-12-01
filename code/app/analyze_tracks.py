"""Analyze tracks with librosa: BPM, musical key, loudness. Writes analysis.json (resumable).

Usage:
    python analyze_tracks.py              # analyze every track in subgenre_sample.csv not yet done
    python analyze_tracks.py --limit 5    # only the first N pending tracks (for testing)
"""
import argparse, csv, json, os, sys
from cache_utils import Cache
import bpm_utils
import numpy as np
import librosa

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis.json')
SR = 22050
SECONDS = 60  # analyze the first minute of each track

# Krumhansl-Schmuckler key profiles
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']


def estimate_key(y, sr):
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
    prof = chroma.mean(axis=1)
    best = (-2, None, None)
    for shift in range(12):
        for name, base in (('major', MAJOR), ('minor', MINOR)):
            r = np.corrcoef(np.roll(base, shift), prof)[0, 1]
            if r > best[0]:
                best = (r, shift, name)
    _, shift, mode = best
    return f"{NOTES[shift]} {mode}"


def analyze(path, window=None, family='Unclassified', bound=None):
    """window = (lo, hi) the tempo is folded into (half or double time), from the BPM range setting."""
    y, sr = librosa.load(path, sr=SR, mono=True, duration=SECONDS)
    tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
    raw = float(np.atleast_1d(tempo)[0])
    lo, hi = window or (bpm_utils.DEFAULTS['min'], bpm_utils.DEFAULTS['max'])
    bpm = bpm_utils.fold(raw, lo, hi, bound)
    rms = librosa.feature.rms(y=y)[0]
    loudness_db = float(20 * np.log10(np.mean(rms) + 1e-9))
    return {
        'bpm': round(bpm, 1),
        'key': estimate_key(y, sr),
        'loudness': round(loudness_db, 1),
        'bpm_raw': round(raw, 1),
        'bpm_window': [lo, hi],
        'genre': family,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--refresh', action='store_true', help='redo every track, ignoring cached results')
    args = ap.parse_args()

    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    files = [r['File'] for r in rows]
    family = {r['File']: bpm_utils.family_of(r['Subgenre']) for r in rows}
    settings = bpm_utils.load_settings()
    print(f"BPM range {settings['min']:g} to {settings['max']:g}, genre windows {'on' if settings['genre_windows'] else 'off'}", flush=True)
    results = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    cache = Cache('analysis.json')
    pending = cache.pending(files, results, lambda n: os.path.exists(os.path.join(MUSIC_DIR, n)), args.refresh)
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to analyze ({cache.complete_count(files, results)} already complete)" + (" [refresh]" if args.refresh else ""))

    for i, name in enumerate(pending, 1):
        try:
            fam = family.get(name, 'Unclassified')
            cache.update(results, name, analyze(os.path.join(MUSIC_DIR, name), bpm_utils.window_for(fam, settings), fam, (settings['min'], settings['max'])))
            print(f"[{i}/{len(pending)}] {name[:70]}  {results[name]}")
        except Exception as e:
            cache.update(results, name, {'error': str(e)[:200]})
            print(f"[{i}/{len(pending)}] ERROR {name[:70]}: {e}")
        if i % 25 == 0 or i == len(pending):
            with open(OUT_PATH, 'w', encoding='utf-8') as f:
                json.dump(results, f, ensure_ascii=False, indent=1)
            cache.save()
    print('saved', OUT_PATH)


if __name__ == '__main__':
    main()

