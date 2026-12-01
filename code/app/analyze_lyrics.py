"""Fetch lyrics for each track. Writes analysis_lyrics.json (resumable, retries incomplete entries, --refresh redoes all).

Sources, in order:
  1. lyrics embedded in the file's tags (ID3 USLT)
  2. LRCLIB (https://lrclib.net), a free lyrics database that needs no key. Only the artist and title are sent.

Each entry: {'source': 'tag'|'lrclib', 'text': plain lyrics, 'instrumental': bool, 'synced': bool, 'matched': 'Artist - Title'}
A track nothing was found for is saved as {'source': 'none'} and counts as incomplete, so it is retried (up to 3 times).

Usage:
    python analyze_lyrics.py --limit 5     # test
    python analyze_lyrics.py               # every track that still needs lyrics
    python analyze_lyrics.py --refresh     # look everything up again
"""
import argparse, csv, json, os, re, time, urllib.error, urllib.parse, urllib.request

from cache_utils import Cache

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis_lyrics.json')
API = 'https://lrclib.net/api'
UA = 'dj-library-lyrics/1.0'
PAUSE = 0.25          # seconds between requests, to be polite to a free service

JUNK = re.compile(r'\s*[\(\[][^\)\]]*(official|video|audio|lyric|visuali[sz]er|hd|4k|remaster|explicit|clean|radio edit)[^\)\]]*[\)\]]', re.I)
FEAT = re.compile(r'\s*[\(\[]\s*(feat\.?|ft\.?|featuring|with)\b[^\)\]]*[\)\]]', re.I)
TIMESTAMP = re.compile(r'^\s*\[\d+:\d+(?:[.:]\d+)?\]\s*', re.M)


def clean_title(t):
    t = JUNK.sub('', t or '')
    t = FEAT.sub('', t)
    t = re.sub(r'\s*\[[A-Za-z0-9_-]{11}\]\s*$', '', t)       # trailing [youtube id]
    t = re.sub(r'^[\'"‘“](.+)[\'"’”]$', r'\1', t.strip())
    return t.strip(' -–')


def primary_artist(a):
    a = re.split(r',|&| feat\.?| ft\.?| x | with | and ', a or '', flags=re.I)[0]
    return a.strip()


def norm(s):
    return re.sub(r'[^a-z0-9]+', ' ', (s or '').lower()).strip()


def http_json(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


def plain_text(rec):
    text = (rec.get('plainLyrics') or '').strip()
    if not text and rec.get('syncedLyrics'):
        text = TIMESTAMP.sub('', rec['syncedLyrics']).strip()
    return text


def from_record(rec):
    text = plain_text(rec)
    return {'source': 'lrclib', 'text': text, 'instrumental': bool(rec.get('instrumental')),
            'synced': bool(rec.get('syncedLyrics')), 'matched': f"{rec.get('artistName', '')} - {rec.get('trackName', '')}"}


def embedded(path):
    try:
        from mutagen.id3 import ID3
        tags = ID3(path)
        for k in tags.keys():
            if k.startswith('USLT'):
                text = str(tags[k].text).strip()
                if len(text) > 40:
                    return {'source': 'tag', 'text': text, 'instrumental': False, 'synced': False, 'matched': 'embedded tag'}
    except Exception:
        pass
    return None


def lookup(artist, title):
    """LRCLIB exact lookup, then a search fallback that must agree on the title and artist."""
    a1, t1 = primary_artist(artist), clean_title(title)
    if not t1:
        return None
    for a in dict.fromkeys([artist, a1]):
        try:
            q = urllib.parse.urlencode({'artist_name': a, 'track_name': t1})
            rec = http_json(f'{API}/get?{q}')
            if rec and (plain_text(rec) or rec.get('instrumental')):
                return from_record(rec)
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
        time.sleep(PAUSE)
    q = urllib.parse.urlencode({'q': f'{a1} {t1}'})
    for rec in http_json(f'{API}/search?{q}')[:8]:
        if norm(rec.get('trackName')) == norm(t1) or norm(t1) in norm(rec.get('trackName')):
            if norm(a1) in norm(rec.get('artistName')) or norm(rec.get('artistName')) in norm(a1):
                if plain_text(rec) or rec.get('instrumental'):
                    return from_record(rec)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--refresh', action='store_true', help='look every track up again, ignoring cached results')
    args = ap.parse_args()

    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = {r['File']: r for r in csv.DictReader(f)}
    files = list(rows)
    results = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    cache = Cache('analysis_lyrics.json')
    pending = cache.pending(files, results, lambda n: os.path.exists(os.path.join(MUSIC_DIR, n)), args.refresh)
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to look up ({cache.complete_count(files, results)} already complete)"
          + (' [refresh]' if args.refresh else ''), flush=True)

    for i, name in enumerate(pending, 1):
        r = rows[name]
        try:
            rec = embedded(os.path.join(MUSIC_DIR, name)) or lookup(r['Artist'], r['Track'])
            if rec is None:
                rec = {'source': 'none'}
            cache.update(results, name, rec)
            what = 'instrumental' if rec.get('instrumental') else (f"{len(rec.get('text', ''))} chars" if rec.get('text') else 'not found')
            print(f"[{i}/{len(pending)}] {r['Artist'][:28]} - {r['Track'][:34]}  {what}", flush=True)
        except Exception as e:
            cache.update(results, name, {'error': str(e)[:150]})
            print(f"[{i}/{len(pending)}] ERROR {r['Artist'][:28]} - {r['Track'][:34]}: {e}", flush=True)
        time.sleep(PAUSE)
        if i % 20 == 0 or i == len(pending):
            tmp = OUT_PATH + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(results, f, ensure_ascii=False)
            os.replace(tmp, OUT_PATH)
            cache.save()
    print('saved', OUT_PATH, flush=True)


if __name__ == '__main__':
    main()
