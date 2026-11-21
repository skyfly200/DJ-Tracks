"""Tag instruments and vocals with YAMNet (TensorFlow Hub). Writes analysis_instruments.json (resumable).

Usage:
    python analyze_instruments.py --limit 3   # test
    python analyze_instruments.py             # all tracks
"""
import argparse, csv, json, os
import numpy as np
import librosa
import tensorflow_hub as hub

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis_instruments.json')
SECONDS = 180
TOP_N = 6
# YAMNet / AudioSet class names we report as instruments or vocals
WANTED = {
    'Piano', 'Electric piano', 'Organ', 'Keyboard (musical)', 'Synthesizer', 'Acoustic guitar', 'Electric guitar',
    'Bass guitar', 'Guitar', 'Drum kit', 'Snare drum', 'Bass drum', 'Hi-hat', 'Cymbal', 'Tambourine', 'Violin, fiddle',
    'Cello', 'Double bass', 'Harp', 'Saxophone', 'Trumpet', 'Trombone', 'Flute', 'Clarinet', 'Harmonica', 'Banjo',
    'Ukulele', 'Mandolin', 'Steel guitar, slide guitar', 'Sitar', 'Accordion', 'Bagpipes', 'Steelpan', 'Marimba, xylophone',
    'Vibraphone', 'Bell', 'Singing', 'Male singing', 'Female singing', 'Choir', 'Rapping', 'Speech', 'Beatboxing',
    'Scratching (performance technique)', 'Sampler', 'Drum machine', 'Theremin', 'Maraca', 'Percussion',
}


def load_labels(model):
    path = model.class_map_path().numpy().decode('utf-8')
    with open(path, encoding='utf-8') as f:
        return [row['display_name'] for row in csv.DictReader(f)]


def tag(path, model, labels):
    y, _ = librosa.load(path, sr=16000, mono=True, duration=SECONDS)
    scores, _, _ = model(y.astype(np.float32))
    mean = scores.numpy().mean(axis=0)
    ranked = sorted(((mean[i], labels[i]) for i in range(len(labels)) if labels[i] in WANTED), reverse=True)
    return [{'label': lab, 'score': round(float(s), 3)} for s, lab in ranked[:TOP_N] if s > 0.01]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    args = ap.parse_args()
    model = hub.load('https://tfhub.dev/google/yamnet/1')
    labels = load_labels(model)
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        files = [r['File'] for r in csv.DictReader(f)]
    results = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    pending = [n for n in files if n not in results and os.path.exists(os.path.join(MUSIC_DIR, n))]
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to tag ({len(results)} already done)", flush=True)
    for i, name in enumerate(pending, 1):
        try:
            results[name] = tag(os.path.join(MUSIC_DIR, name), model, labels)
            print(f"[{i}/{len(pending)}] {name[:55]}  {[r['label'] for r in results[name]][:3]}", flush=True)
        except Exception as e:
            results[name] = {'error': str(e)[:200]}
            print(f"[{i}/{len(pending)}] ERROR {name[:55]}: {e}", flush=True)
        if i % 10 == 0 or i == len(pending):
            with open(OUT_PATH, 'w', encoding='utf-8') as f:
                json.dump(results, f, ensure_ascii=False, indent=1)
    print('saved', OUT_PATH, flush=True)


if __name__ == '__main__':
    main()

