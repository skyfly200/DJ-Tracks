"""Apply tag edits exported from the dashboard (genre_edits.json) to the CSV, track_metadata.json and ID3 tags.

Usage:
    python apply_genre_edits.py genre_edits.json            # apply
    python apply_genre_edits.py genre_edits.json --dry-run  # preview

Each edit may contain: file, genre, subgenres (list), moods (list), descriptors (list).
Older edits with only family/style still work (style becomes the single subgenre).
ID3 tags written: TCON = genre, TXXX:SUBGENRE, TXXX:MOOD, TXXX:DESCRIPTOR.
Old genre tags are logged to tag_backup_v2.json.
"""
import argparse, csv, json, os
from mutagen.id3 import ID3, TCON, TXXX, ID3NoHeaderError
from mutagen.mp4 import MP4

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
META_PATH = os.path.join(MUSIC_DIR, 'track_metadata.json')
BACKUP_PATH = os.path.join(MUSIC_DIR, 'tag_backup_v2.json')
FIELDS = ['#', 'File', 'Track', 'Artist', 'Tagged genre', 'Subgenre', 'Confidence']


def clean(values):
    out = []
    for v in values or []:
        s = str(v).strip()
        if s and s not in out:
            out.append(s)
    return out


def write_tags(path, genre, subs, moods, descs):
    if path.lower().endswith('.m4a'):
        mp4 = MP4(path)
        old = (mp4.tags.get('\xa9gen') or [''])[0] if mp4.tags else ''
        mp4.tags['\xa9gen'] = [genre]
        mp4.save()
        return old
    try:
        tags = ID3(path)
    except ID3NoHeaderError:
        tags = ID3()
    old = str(tags['TCON'].text[0]) if 'TCON' in tags else ''
    for key in ('TCON', 'TXXX:SUBGENRE', 'TXXX:MOOD', 'TXXX:DESCRIPTOR'):
        tags.delall(key)
    tags.add(TCON(encoding=3, text=[genre]))
    if subs:
        tags.add(TXXX(encoding=3, desc='SUBGENRE', text=subs))
    if moods:
        tags.add(TXXX(encoding=3, desc='MOOD', text=moods))
    if descs:
        tags.add(TXXX(encoding=3, desc='DESCRIPTOR', text=descs))
    tags.save(path, v2_version=3)
    return old


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('edits')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    with open(args.edits, encoding='utf-8') as f:
        edits = json.load(f)
    if isinstance(edits, dict):
        edits = [dict(file=k, **v) for k, v in edits.items()]

    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    by_file = {r['File']: r for r in rows}
    meta = json.load(open(META_PATH, encoding='utf-8')) if os.path.exists(META_PATH) else {}
    backup = {}
    done = skipped = errors = 0
    for e in edits:
        name = e.get('file', '')
        row = by_file.get(name)
        genre = (e.get('genre') or e.get('family') or '').strip()
        subs = clean(e.get('subgenres')) or clean([e.get('style')])
        moods = clean(e.get('moods'))
        descs = clean(e.get('descriptors'))
        if row is None or not genre or not subs:
            skipped += 1
            print(f"[skip] {name}: missing in CSV, genre or subgenre")
            continue
        print(f"[{'plan' if args.dry_run else 'ok'}] {row['#']:>4}  {row['Artist']} - {row['Track']}  ->  "
              f"{genre} | {', '.join(subs)} | moods: {', '.join(moods) or '-'} | desc: {', '.join(descs) or '-'}")
        if args.dry_run:
            continue
        row['Subgenre'] = ' / '.join(subs)
        row['Confidence'] = 'Manual'
        meta[name] = {'genre': genre, 'subgenres': subs, 'moods': moods, 'descriptors': descs}
        try:
            backup[name] = write_tags(os.path.join(MUSIC_DIR, name), genre, subs, moods, descs)
            done += 1
        except Exception as ex:
            errors += 1
            print(f"       tag error on {name}: {ex}")

    if not args.dry_run and done:
        with open(CSV_PATH, 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.DictWriter(f, fieldnames=FIELDS, extrasaction='ignore')
            w.writeheader()
            w.writerows(rows)
        with open(META_PATH, 'w', encoding='utf-8') as f:
            json.dump(meta, f, ensure_ascii=False, indent=1)
        log = json.load(open(BACKUP_PATH, encoding='utf-8')) if os.path.exists(BACKUP_PATH) else {}
        log.update(backup)
        with open(BACKUP_PATH, 'w', encoding='utf-8') as f:
            json.dump(log, f, ensure_ascii=False, indent=1)
    print(f"\nEdits: {len(edits)}  applied: {done}  skipped: {skipped}  errors: {errors}" +
          ('  (dry run)' if args.dry_run else ''))


if __name__ == '__main__':
    main()
