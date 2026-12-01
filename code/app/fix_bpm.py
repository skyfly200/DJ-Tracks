"""Re-fit every track's BPM to the chosen range, without re-analysing any audio.

Uses the stored raw estimate (bpm_raw) and folds it into the BPM range from bpm_settings.json (set in the dashboard),
narrowed by the track's genre window when that option is on. See bpm_utils.py.

Writes analysis.json entries: bpm (folded), bpm_raw (original estimate), bpm_window (lo, hi), genre.
Usage:  python fix_bpm.py
"""
import csv, json, os

import bpm_utils as B

LIB = B.LIB
BASIC = os.path.join(LIB, 'analysis.json')
CSV_PATH = os.path.join(LIB, 'subgenre_sample.csv')


def main():
    s = B.load_settings()
    print(f"BPM range {s['min']:g} to {s['max']:g}, genre windows {'on' if s['genre_windows'] else 'off'}", flush=True)
    rows = list(csv.DictReader(open(CSV_PATH, encoding='utf-8-sig')))
    fam = {r['File']: B.family_of(r['Subgenre']) for r in rows}
    data = json.load(open(BASIC, encoding='utf-8'))
    changed = outside = total = 0
    for name, v in data.items():
        if not isinstance(v, dict) or not v.get('bpm'):
            continue
        total += 1
        raw = v.get('bpm_raw', v['bpm'])
        g = fam.get(name, 'Unclassified')
        lo, hi = B.window_for(g, s)
        new = round(B.fold(raw, lo, hi, (s['min'], s['max'])), 1)
        if abs(new - v['bpm']) > 0.05:
            changed += 1
        if not (s['min'] <= new <= s['max']):
            outside += 1
        v.update({'bpm': new, 'bpm_raw': round(raw, 1), 'bpm_window': [lo, hi], 'genre': g})
    tmp = BASIC + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, BASIC)
    print(f'[{total}/{total}] fitted {total} tracks to the range; BPM changed on {changed}; '
          f'{outside} still outside it (no half or double-time fits)', flush=True)


if __name__ == '__main__':
    main()
