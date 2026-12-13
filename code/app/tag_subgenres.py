"""Label new music files in the library folder (dj_config.py) with subgenres and write them to the genre tag.

Usage:
    python tag_subgenres.py              # label + tag every file not yet in the CSV
    python tag_subgenres.py --dry-run    # show what would change, write nothing
    python tag_subgenres.py --no-llm     # use only the artist rules, no API calls

Classification order for each new file:
  1. title_overrides in subgenre_rules.json (exact title match)
  2. OpenRouter LLM (set OPENROUTER_API_KEY; optional OPENROUTER_MODEL)
  3. artist rules in subgenre_rules.json (fallback when the LLM is off or fails)
  4. otherwise Unclassified (left untouched)

Results are appended to subgenre_sample.csv, the genre tag becomes "Top genre - Subgenre",
and the old genre values are logged to tag_backup.json. LLM answers are cached in llm_cache.json.
"""
import argparse, csv, json, os, re, sys, time, urllib.request, urllib.error
from mutagen.id3 import ID3, TCON, ID3NoHeaderError
from mutagen.mp4 import MP4

from dj_config import MUSIC_DIR
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
RULES_PATH = os.path.join(MUSIC_DIR, 'subgenre_rules.json')
BACKUP_PATH = os.path.join(MUSIC_DIR, 'tag_backup.json')
CACHE_PATH = os.path.join(MUSIC_DIR, 'llm_cache.json')
EXTS = ('.mp3', '.m4a')
FIELDS = ['#', 'File', 'Track', 'Artist', 'Tagged genre', 'Subgenre', 'Confidence']
OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'
DEFAULT_MODEL = 'anthropic/claude-haiku-4.5'
BATCH = 25

SYSTEM = (
    "You classify music tracks into specific subgenres (for example 'Deep house', 'Lo-fi hip-hop', "
    "'Nu-disco', 'Trip-hop', 'Indie rock', 'Neo-soul', 'Dubstep', 'Reggaeton'). "
    "You get a numbered list of tracks as 'artist - title'. Use the artist and the title. "
    "If you are not sure, give your best guess and mark confidence Low. "
    "Reply ONLY with a JSON array, one object per track: "
    '{"i": <number>, "subgenre": "<short label>", "confidence": "High" | "Medium" | "Low"}. No other text.'
)


def top_genre(sub):
    s = sub.lower()
    if 'hip-hop' in s or ' rap' in s or 'boom bap' in s or 'grime' in s or 'drill' in s: return 'Hip-Hop'
    if 'jazz' in s or 'swing' in s or 'standards' in s or 'bossa' in s: return 'Jazz'
    if 'folk' in s or 'bluegrass' in s or 'americana' in s: return 'Folk'
    if 'reggae' in s or 'dancehall' in s or 'calypso' in s or 'soca' in s: return 'Reggae'
    if 'samba' in s or 'bolero' in s or 'reggaeton' in s or 'brazilian' in s or 'latin' in s: return 'Latin'
    if 'rock' in s or 'metal' in s or 'punk' in s: return 'Rock'
    if 'soul' in s or 'r&b' in s: return 'R&B / Soul'
    if 'pop' in s: return 'Pop'
    return 'Electronic'


def read_info(path):
    """Return (artist, title, existing_genre) from tags, with file-name fallback."""
    artist = title = genre = ''
    try:
        if path.lower().endswith('.m4a'):
            t = MP4(path).tags or {}
            artist = (t.get('\xa9ART') or [''])[0]
            title = (t.get('\xa9nam') or [''])[0]
            genre = (t.get('\xa9gen') or [''])[0]
        else:
            try:
                t = ID3(path)
                artist = str(t['TPE1'].text[0]) if 'TPE1' in t else ''
                title = str(t['TIT2'].text[0]) if 'TIT2' in t else ''
                genre = str(t['TCON'].text[0]) if 'TCON' in t else ''
            except ID3NoHeaderError:
                pass
    except Exception:
        pass
    base = os.path.splitext(os.path.basename(path))[0]
    m = re.match(r'^(.*?) - (.*)$', base)
    if not artist.strip():
        artist = m.group(1) if m else 'Unknown'
    if not title.strip():
        title = m.group(2) if m else base
    return artist.strip(), title.strip(), genre.strip()


def llm_label(items, model, api_key):
    """items: list of (artist, title). Returns {index: (subgenre, confidence)}; {} on failure."""
    listing = '\n'.join(f"{i}. {a} - {t}" for i, (a, t) in enumerate(items))
    body = {
        'model': model,
        'temperature': 0,
        'messages': [{'role': 'system', 'content': SYSTEM},
                     {'role': 'user', 'content': listing}],
    }
    req = urllib.request.Request(
        OPENROUTER_URL, data=json.dumps(body).encode('utf-8'), method='POST',
        headers={'Authorization': f'Bearer {api_key}', 'Content-Type': 'application/json'})
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.load(r)
            text = data['choices'][0]['message']['content']
            m = re.search(r'\[.*\]', text, re.S)
            arr = json.loads(m.group(0))
            out = {}
            for obj in arr:
                sub = str(obj.get('subgenre', '')).strip()
                if sub:
                    out[int(obj['i'])] = (sub, str(obj.get('confidence', 'Medium')).strip() or 'Medium')
            return out
        except (urllib.error.URLError, urllib.error.HTTPError, ValueError, KeyError, json.JSONDecodeError) as e:
            print(f"  LLM call failed (attempt {attempt}): {e}")
            time.sleep(3)
    return {}


def classify_rules(artist, rules):
    a = artist.lower()
    for key, sub in rules:
        if key.lower() in a:
            if sub.endswith('?'):
                return sub[:-1], 'Low'
            return sub, 'Medium'
    return 'Unclassified', 'None'


def write_genre(path, text):
    """Write the genre tag, returning the previous value."""
    if path.lower().endswith('.m4a'):
        mp4 = MP4(path)
        old = (mp4.tags.get('\xa9gen') or [''])[0] if mp4.tags else ''
        mp4.tags['\xa9gen'] = [text]
        mp4.save()
        return old
    try:
        tags = ID3(path)
    except ID3NoHeaderError:
        tags = ID3()
    old = str(tags['TCON'].text[0]) if 'TCON' in tags else ''
    tags.delall('TCON')
    tags.add(TCON(encoding=3, text=[text]))
    tags.save(path, v2_version=3)
    return old


def load_json(path):
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    return {}


def save_json(path, data):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='show changes without writing anything')
    ap.add_argument('--no-tags', action='store_true', help='update the CSV only, do not touch file tags')
    ap.add_argument('--no-llm', action='store_true', help='skip the LLM and use only the artist rules')
    ap.add_argument('--no-retry', action='store_true', help='do not retry rows that are still Unclassified')
    args = ap.parse_args()

    cfg = load_json(RULES_PATH)
    rules = [tuple(r) for r in cfg.get('rules', [])]
    title_overrides = cfg.get('title_overrides', {})

    api_key = os.environ.get('OPENROUTER_API_KEY', '').strip()
    model = os.environ.get('OPENROUTER_MODEL', DEFAULT_MODEL).strip() or DEFAULT_MODEL
    use_llm = bool(api_key) and not args.no_llm
    if not args.no_llm and not api_key:
        print('OPENROUTER_API_KEY not set: falling back to artist rules only.')

    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        existing = list(csv.DictReader(f))
    known = {r['File'] for r in existing}
    next_no = max((int(r['#']) for r in existing if r['#'].isdigit()), default=0) + 1

    new_files = sorted(
        (n for n in os.listdir(MUSIC_DIR)
         if n.lower().endswith(EXTS) and os.path.isfile(os.path.join(MUSIC_DIR, n)) and n not in known),
        key=str.lower)
    # Rows that came back unlabelled are an opportunity to try again: the rules may have changed, or an LLM key is
    # now set. Audio-inferred rows are only replaced by a real label from the LLM.
    retry_rows = [r for r in existing
                  if os.path.isfile(os.path.join(MUSIC_DIR, r['File'])) and not args.no_retry
                  and (r['Subgenre'] in ('Unclassified', '') or (use_llm and r['Confidence'] == 'Inferred'))]
    if not new_files and not retry_rows:
        print('No new music files and nothing to retry.')
        return
    if retry_rows:
        print(f'{len(new_files)} new file(s) and {len(retry_rows)} earlier unlabelled row(s) to retry.')

    # Step 1: read tags and resolve title overrides / cache.
    items = []
    for name in new_files:
        path = os.path.join(MUSIC_DIR, name)
        artist, title, genre = read_info(path)
        items.append({'name': name, 'path': path, 'artist': artist, 'title': title, 'genre': genre,
                      'sub': None, 'conf': None, 'source': None, 'row': None})
    for r in retry_rows:
        path = os.path.join(MUSIC_DIR, r['File'])
        artist, title, genre = read_info(path)
        items.append({'name': r['File'], 'path': path, 'artist': artist, 'title': title, 'genre': genre,
                      'sub': None, 'conf': None, 'source': None, 'row': r})

    cache = load_json(CACHE_PATH)
    for it in items:
        if it['title'] in title_overrides:
            it['sub'], it['conf'], it['source'] = title_overrides[it['title']], 'Medium', 'override'
            continue
        key = f"{it['artist']} | {it['title']}"
        if key in cache:
            it['sub'], it['conf'], it['source'] = cache[key]['subgenre'], cache[key]['confidence'], 'llm-cache'

    # Step 2: LLM for everything still unlabeled.
    pending = [it for it in items if it['sub'] is None]
    if use_llm and pending:
        print(f"Asking {model} to classify {len(pending)} track(s) in batches of {BATCH}...")
        for start in range(0, len(pending), BATCH):
            chunk = pending[start:start + BATCH]
            answers = llm_label([(it['artist'], it['title']) for it in chunk], model, api_key)
            for i, it in enumerate(chunk):
                if i in answers:
                    it['sub'], it['conf'], it['source'] = answers[i][0], answers[i][1], 'llm'
                    cache[f"{it['artist']} | {it['title']}"] = {
                        'subgenre': it['sub'], 'confidence': it['conf'], 'model': model}
            save_json(CACHE_PATH, cache)

    # Step 3: artist rules for anything still unlabeled.
    for it in items:
        if it['sub'] is None:
            it['sub'], it['conf'] = classify_rules(it['artist'], rules)
            it['source'] = 'rules' if it['sub'] != 'Unclassified' else 'none'

    # Step 4: write CSV rows, tags and backup log.
    new_rows, backup = [], {}
    counts = {'labeled': 0, 'unclassified': 0, 'tagged': 0, 'tag_errors': 0, 'relabelled': 0}
    for it in items:
        if it['row'] is not None:                 # an earlier unlabelled row: update it in place, never duplicate it
            row = it['row']
            if it['sub'] == 'Unclassified' or it['sub'] == row['Subgenre']:
                counts['unclassified'] += 1
                continue
            row['Subgenre'], row['Confidence'] = it['sub'], it['conf']
            counts['relabelled'] += 1
        else:
            row = {'#': str(next_no), 'File': it['name'], 'Track': it['title'], 'Artist': it['artist'],
                   'Tagged genre': it['genre'] or '(none)', 'Subgenre': it['sub'], 'Confidence': it['conf']}
            next_no += 1
            new_rows.append(row)
        if it['sub'] == 'Unclassified':
            counts['unclassified'] += 1
            print(f"[skip] {row['#']:>4}  {it['artist']} - {it['title']}  (no label)")
            continue
        counts['labeled'] += 1
        text = f"{top_genre(it['sub'])} - {it['sub']}"
        print(f"[{'plan' if args.dry_run else 'ok'}] {row['#']:>4}  {it['artist']} - {it['title']}  ->  {text}  [{it['source']}]")
        if args.dry_run or args.no_tags:
            continue
        try:
            backup[it['name']] = write_genre(it['path'], text)
            counts['tagged'] += 1
        except Exception as e:
            counts['tag_errors'] += 1
            print(f"       tag error on {it['name']}: {e}")

    if not args.dry_run:
        if counts['relabelled']:                  # rows changed in place, so rewrite the whole file safely
            tmp = CSV_PATH + '.tmp'
            with open(tmp, 'w', encoding='utf-8-sig', newline='') as f:
                w = csv.DictWriter(f, fieldnames=FIELDS)
                w.writeheader()
                w.writerows(existing + new_rows)
            os.replace(tmp, CSV_PATH)
        else:
            with open(CSV_PATH, 'a', encoding='utf-8', newline='') as f:
                csv.DictWriter(f, fieldnames=FIELDS).writerows(new_rows)
        if backup:
            log = load_json(BACKUP_PATH)
            log.update(backup)
            save_json(BACKUP_PATH, log)

    print(f"\nChecked: {len(items)}  relabelled earlier rows: {counts['relabelled']}  labeled: {counts['labeled']}  "
          f"unclassified: {counts['unclassified']}  tagged: {counts['tagged']}  "
          f"tag errors: {counts['tag_errors']}" + ('  (dry run, nothing written)' if args.dry_run else ''))


if __name__ == '__main__':
    main()

