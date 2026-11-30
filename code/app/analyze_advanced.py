"""Advanced librosa analysis: tonal balance and song structure. Writes analysis_advanced.json (resumable).

Usage:
    python analyze_advanced.py              # all tracks not yet done
    python analyze_advanced.py --limit 3    # test on a few tracks
"""
import argparse, csv, json, os
import numpy as np
import librosa

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis_advanced.json')
SR = 22050
SECONDS = 180  # up to 3 minutes: enough for structure, keeps runtime reasonable

BANDS = [('sub', 20, 60), ('bass', 60, 250), ('low_mid', 250, 500), ('mid', 500, 2000),
         ('upper_mid', 2000, 6000), ('air', 6000, 16000)]


def tonal_balance(y, sr):
    S = np.abs(librosa.stft(y, n_fft=4096)) ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=4096)
    power = S.mean(axis=1)
    total = power.sum() + 1e-12
    out = {}
    for name, lo, hi in BANDS:
        mask = (freqs >= lo) & (freqs < hi)
        out[name] = round(float(power[mask].sum() / total * 100), 1)  # % of energy
    out['centroid_hz'] = round(float(librosa.feature.spectral_centroid(y=y, sr=sr).mean()), 0)
    out['rolloff_hz'] = round(float(librosa.feature.spectral_rolloff(y=y, sr=sr).mean()), 0)
    out['flatness'] = round(float(librosa.feature.spectral_flatness(y=y).mean()), 4)
    return out


def structure(y, sr):
    """Approximate section boundaries from self-similarity of MFCC+chroma, labelled by energy."""
    hop = 512
    mfcc = librosa.feature.mfcc(y=y, sr=sr, n_mfcc=20, hop_length=hop)
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=hop)
    feats = librosa.util.normalize(np.vstack([librosa.util.normalize(mfcc, axis=1),
                                               librosa.util.normalize(chroma, axis=1)]), axis=1)
    k = max(2, min(12, feats.shape[1] // 40))
    bounds = librosa.segment.agglomerative(feats, k)
    times = librosa.frames_to_time(bounds, sr=sr, hop_length=hop)
    rms = librosa.feature.rms(y=y, hop_length=hop)[0]
    rms_t = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=hop)
    duration = len(y) / sr
    edges = list(times) + [duration]
    sections = []
    loud_all = np.mean(rms) + 1e-9
    for i in range(len(edges) - 1):
        a, b = float(edges[i]), float(edges[i + 1])
        m = (rms_t >= a) & (rms_t < b)
        level = float(np.mean(rms[m]) / loud_all) if m.any() else 1.0
        sections.append({'start': round(a, 1), 'end': round(b, 1), 'energy': round(level, 2)})
    return sections


def analyze(path):
    y, sr = librosa.load(path, sr=SR, mono=True, duration=SECONDS)
    return {'tonal_balance': tonal_balance(y, sr), 'sections': structure(y, sr)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    args = ap.parse_args()
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        files = [r['File'] for r in csv.DictReader(f)]
    results = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    pending = [n for n in files if n not in results and os.path.exists(os.path.join(MUSIC_DIR, n))]
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to analyze ({len(results)} already done)", flush=True)
    for i, name in enumerate(pending, 1):
        try:
            results[name] = analyze(os.path.join(MUSIC_DIR, name))
            print(f"[{i}/{len(pending)}] {name[:60]}  sections={len(results[name]['sections'])}", flush=True)
        except Exception as e:
            results[name] = {'error': str(e)[:200]}
            print(f"[{i}/{len(pending)}] ERROR {name[:60]}: {e}", flush=True)
        if i % 10 == 0 or i == len(pending):
            with open(OUT_PATH, 'w', encoding='utf-8') as f:
                json.dump(results, f, ensure_ascii=False, indent=1)
    print('saved', OUT_PATH, flush=True)


if __name__ == '__main__':
    main()

