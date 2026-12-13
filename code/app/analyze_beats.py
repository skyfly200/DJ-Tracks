"""Detect beat positions for the waveform beat grid. Writes analysis_beats.json (resumable).

Stores beat times in seconds per track. Uses the BPM from analysis.json as a tempo prior when available.
Usage:
    python analyze_beats.py --limit 2    # test
    python analyze_beats.py              # all tracks
"""
import argparse, csv, json, os
from cache_utils import Cache
import numpy as np
import librosa

from dj_config import MUSIC_DIR as LIB
CSV_PATH = os.path.join(LIB, 'subgenre_sample.csv')
OUT_PATH = os.path.join(LIB, 'analysis_beats.json')
BASIC = os.path.join(LIB, 'analysis.json')
SR = 11025


def beats_of(path, bpm_hint):
    y, sr = librosa.load(path, sr=SR, mono=True)
    kwargs = {'y': y, 'sr': sr}
    if bpm_hint:
        kwargs['bpm'] = float(bpm_hint)
    _, frames = librosa.beat.beat_track(**kwargs)
    times = librosa.frames_to_time(frames, sr=sr)
    return [round(float(t), 3) for t in times]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--refresh', action='store_true', help='redo every track, ignoring cached results')
    args = ap.parse_args()
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        files = [r['File'] for r in csv.DictReader(f)]
    basic = json.load(open(BASIC, encoding='utf-8')) if os.path.exists(BASIC) else {}
    results = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    cache = Cache('analysis_beats.json')
    pending = cache.pending(files, results, lambda n: os.path.exists(os.path.join(LIB, n)), args.refresh)
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to process ({cache.complete_count(files, results)} already complete)" + (" [refresh]" if args.refresh else ""), flush=True)
    for i, name in enumerate(pending, 1):
        hint = (basic.get(name) or {}).get('bpm') if isinstance(basic.get(name), dict) else None
        try:
            cache.update(results, name, beats_of(os.path.join(LIB, name), hint))
            print(f"[{i}/{len(pending)}] {name[:55]}  {len(results[name])} beats", flush=True)
        except Exception as e:
            cache.update(results, name, [])
            print(f"[{i}/{len(pending)}] ERROR {name[:55]}: {e}", flush=True)
        if i % 10 == 0 or i == len(pending):
            json.dump(results, open(OUT_PATH, 'w', encoding='utf-8'))
            cache.save()
    print('saved', OUT_PATH, flush=True)


if __name__ == '__main__':
    main()
