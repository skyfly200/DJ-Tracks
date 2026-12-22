"""Fetch lyrics for each track. Writes analysis_lyrics.json (resumable, retries incomplete entries, --refresh redoes all).

Sources, in order:
  1. lyrics embedded in the file's tags (ID3 USLT)
  2. LRCLIB (https://lrclib.net), a free lyrics database that needs no key. Only the artist and title are sent.

Each entry: {'source': 'tag'|'lrclib', 'text': plain lyrics, 'instrumental': bool, 'synced': bool, 'matched': 'Artist - Title',
             'lrc': time-stamped lyrics (LRC text, only when LRCLIB has them), 'lrcv': LRC_VERSION}
The time-stamped lines are what the deck waveforms show. Entries saved before 'lrc' existed are looked up once more to add it
(the plain text already found is never lost if that lookup fails).
A track nothing was found for is saved as {'source': 'none', 'v': LOOKUP_VERSION} and counts as incomplete, so it is retried (up to 3 times).
Bumping LOOKUP_VERSION gives tracks an older lookup gave up on a fresh set of tries.
If LRCLIB keeps throttling (HTTP 429) the run stops without counting a try against the track; run it again later.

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
PAUSE = 0.5           # seconds between requests, to be polite to a free service (it throttles at about 0.25)
LRC_VERSION = 1       # entries without this (and with synced lyrics on LRCLIB) are fetched again once, to add the time stamps
LOOKUP_VERSION = 2    # bump when the lookup gets better: 'not found' entries from an older lookup get a fresh set of tries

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


class RateLimited(Exception):
    """LRCLIB kept answering 429 (or 5xx) after backing off. The run stops; nothing is recorded for the track."""


BACKOFF = [2, 5, 15, 30]   # seconds to wait after each 429 / 5xx before trying again


def http_json(url):
    """GET a JSON answer. 404 is returned as None. 429 and 5xx are retried with a back-off and raise RateLimited if they persist.
    (Before this, a throttled search was swallowed and the track was saved as 'not found'.)"""
    for wait in BACKOFF + [None]:
        req = urllib.request.Request(url, headers={'User-Agent': UA})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code != 429 and e.code < 500:
                raise
            if wait is None:
                raise RateLimited(f'LRCLIB answered {e.code} {len(BACKOFF) + 1} times in a row') from e
            retry_after = e.headers.get('Retry-After') if e.headers else None
            time.sleep(float(retry_after) if retry_after and retry_after.isdigit() else wait)


def plain_text(rec):
    text = (rec.get('plainLyrics') or '').strip()
    if not text and rec.get('syncedLyrics'):
        text = TIMESTAMP.sub('', rec['syncedLyrics']).strip()
    return text


def from_record(rec):
    text = plain_text(rec)
    return {'source': 'lrclib', 'text': text, 'instrumental': bool(rec.get('instrumental')),
            'synced': bool(rec.get('syncedLyrics')), 'lrc': (rec.get('syncedLyrics') or '').strip(), 'lrcv': LRC_VERSION,
            'matched': f"{rec.get('artistName', '')} - {rec.get('trackName', '')}"}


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


VERSION = re.compile(r'\s*[\(\[][^\)\]]*(remix|edit|mix|flip|bootleg|rework|vip|version|live|acoustic|instrumental|extended|reprise)[^\)\]]*[\)\]]\s*', re.I)
TRAIL_FEAT = re.compile(r'\s+[\(\[]?\s*(feat\.?|ft\.?|featuring|with)\s+.*$', re.I)
BRACKETS = re.compile(r'\s*(\([^\)]*\)|\[[^\]]*\]|\{[^\}]*\})\s*')
TRAIL_TAG = re.compile(r'\s+-\s+(mixed|dirty|clean|explicit|original mix|extended mix|radio edit)\s*$', re.I)
YT_ID = re.compile(r'\s*\[[A-Za-z0-9_-]{11}\]\s*$')
# 'Artist - Title', 'Artist- Title' (no space before the dash), 'Title | Artist', 'Title by Artist'
SPLIT = re.compile(r'\s*[-–]\s+|\s+[-–]\s*')
NO_ARTIST = {'', 'unknown artist', 'na', 'various artists', 'unknown'}
MAX_GETS = 14          # exact lookups per track, so one messy title cannot use up the rate limit
PAIR_GETS = 6          # ... and per reading of the tags, so the later readings get a turn


def artists_of(artist):
    parts = [x.strip() for x in re.split(r',|&| feat\.?| ft\.?| x | with | and ', artist or '', flags=re.I) if x.strip()]
    return list(dict.fromkeys([artist] + parts))[:4]


def title_variants(artist, title):
    """From most to least exact: the cleaned title, without a trailing 'ft. X', without a remix tag, without a repeated 'Artist - ' prefix,
    and finally with every bracketed part removed ('(ASOT 1165) [Tune Of The Week]')."""
    out = []
    t = clean_title(title)
    out.append(t)
    t = TRAIL_FEAT.sub('', t).strip()
    out.append(t)
    t = VERSION.sub(' ', t).strip(' -–')
    out.append(t)
    for a in artists_of(artist):
        m = re.match(re.escape(a) + r'\s*[-–:]\s*(.+)$', t, re.I)
        if m:
            out.append(m.group(1).strip())
    m = re.match(r'(.+?)\s+by\s+.+$', t, re.I)       # 'TRNDSETTR by Black Coast'
    if m:
        out.append(m.group(1).strip())
    bare = TRAIL_TAG.sub('', BRACKETS.sub(' ', clean_title(title))).strip(' -–"\'')
    bare = re.sub(r'\s+', ' ', TRAIL_FEAT.sub('', bare)).strip()
    out.append(bare)
    return [x for x in dict.fromkeys(out) if x]


def _unquote(s):
    return re.sub(r'^\s*["\'“‘](.+)["\'”’]\s*$', r'\1', s or '').strip()


def candidates(artist, title, filename=''):
    """(artist, title) pairs to look up, best first.

    The tags are often not 'Artist / Title': YouTube channels as the artist ('Tippermusic' / 'Tipper - Furlong'),
    'Unknown Artist' with the real artist in the title ('The Beatles- Dear Prudence'), 'Title | Artist', or an empty title with the
    file named 'Title - Artist'. Each split is tried both ways round; the exact lookup only answers when both halves match a song."""
    artist, title = (artist or '').strip(), (title or '').strip()
    out = []
    if norm(artist) not in NO_ARTIST and title:
        out.append((artist, title))
    texts = [title] if title else []
    if norm(artist) in NO_ARTIST or not title:
        stem = YT_ID.sub('', os.path.splitext(os.path.basename(filename or ''))[0])
        stem = re.sub(r'\s*-\s*unknown artist\s*$', '', stem, flags=re.I)
        if stem:
            texts.append(stem)
        if not title and norm(artist) not in NO_ARTIST:
            texts.append(artist)
    for text in texts:
        t = clean_title(text)
        if '|' in t:
            left, right = [x.strip() for x in t.split('|', 1)]
            out += [(right, left), (left, right)]
        parts = [x for x in SPLIT.split(t, maxsplit=1) if x.strip()]
        if len(parts) == 2:
            left, right = _unquote(parts[0]), _unquote(parts[1])
            out += [(left, right), (right, left)]
        m = re.match(r'(.+?)\s+by\s+(.+?)(\s*[\(\[].*)?$', t, re.I)
        if m:
            out.append((m.group(2).strip(), m.group(1).strip()))
        m = re.match(r'(.+?)\s+["“](.+)["”]\s*$', t)                 # 'Lukas Nelson "We'll be alright"'
        if m:
            out.append((m.group(1).strip(), m.group(2).strip()))
    seen, uniq = set(), []
    for a, t in out:
        key = (norm(a), norm(t))
        if a and t and key[0] not in NO_ARTIST and key not in seen:
            seen.add(key)
            uniq.append((a, t))
    return uniq


def file_seconds(path):
    try:
        from mutagen.mp3 import MP3
        return MP3(path).info.length
    except Exception:
        return None


def _accept(rec, titles, credited, seconds):
    """A search hit counts when its title matches one of ours and the artist or the length (within 3 s) agrees."""
    if not (plain_text(rec) or rec.get('instrumental')):
        return None
    if norm(rec.get('trackName')) not in titles:
        return None
    an = norm(rec.get('artistName'))
    if an and any(c and (c in an or an in c) for c in credited):
        return 'artist'
    if seconds is not None and rec.get('duration') and abs(rec['duration'] - seconds) <= 3:
        return 'length'
    return None


def lookup(artist, title, seconds=None, filename=''):
    """Try each (artist, title) reading of the tags, each title from exact to simplified, against each credited artist with
    LRCLIB's exact lookup. Then fall back to its search: by title and artist, then free text, where a hit must agree on the title
    and on the artist or the track length."""
    pairs = candidates(artist, title, filename)
    gets = 0
    for pi, (a0, t0) in enumerate(pairs):
        tries = [(vi, t, a) for vi, t in enumerate(title_variants(a0, t0)) for a in artists_of(a0)[:3]]
        for vi, t, a in tries[:PAIR_GETS]:
            if gets >= MAX_GETS:
                break
            gets += 1
            q = urllib.parse.urlencode({'artist_name': a, 'track_name': t})
            rec = http_json(f'{API}/get?{q}')
            time.sleep(PAUSE)
            if rec and (plain_text(rec) or rec.get('instrumental')):
                out = from_record(rec)
                if vi > 0 or pi > 0:
                    out['note'] = 'matched a simpler title' if pi == 0 else f'matched as {a} - {t}'
                return out
    for a0, t0 in pairs[:2]:
        variants = title_variants(a0, t0)
        titles = {norm(x) for x in variants}
        artists = artists_of(a0)
        credited = {norm(x) for x in artists if norm(x)}
        queries = [{'track_name': variants[-1], 'artist_name': artists[1] if len(artists) > 1 else artists[0]},
                   {'track_name': variants[-1]},
                   {'q': f'{artists[1] if len(artists) > 1 else artists[0]} {variants[-1]}'}]
        for params in queries:
            results = http_json(f'{API}/search?{urllib.parse.urlencode(params)}') or []
            time.sleep(PAUSE)
            for rec in results[:15]:
                how = _accept(rec, titles, credited, seconds)
                if how:
                    out = from_record(rec)
                    out['note'] = f'matched by title and {how}'
                    return out
    return None


def retry_older_misses(cache, results):
    """Clear the try count of tracks an older lookup gave up on, so an improved lookup gets to try them. Returns how many."""
    n = 0
    for name, v in results.items():
        if isinstance(v, dict) and v.get('source') == 'none' and v.get('v', 1) < LOOKUP_VERSION and cache.attempts.pop(name, None):
            n += 1
    return n


def save(results, cache):
    tmp = OUT_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(results, f, ensure_ascii=False)
    os.replace(tmp, OUT_PATH)
    cache.save()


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
    reset = retry_older_misses(cache, results)
    if reset:
        print(f'{reset} track(s) not found by an older lookup get a fresh set of tries', flush=True)
    pending = cache.pending(files, results, lambda n: os.path.exists(os.path.join(MUSIC_DIR, n)), args.refresh)
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to look up ({cache.complete_count(files, results)} already complete)"
          + (' [refresh]' if args.refresh else ''), flush=True)

    for i, name in enumerate(pending, 1):
        r = rows[name]
        try:
            path = os.path.join(MUSIC_DIR, name)
            rec = embedded(path) or lookup(r['Artist'], r['Track'], file_seconds(path), name)
            old = results.get(name)
            if (rec is None or not (rec.get('text') or rec.get('instrumental'))) and isinstance(old, dict) and (old.get('text') or '').strip():
                rec = dict(old, lrcv=LRC_VERSION)      # time stamp backfill found nothing: keep the lyrics we already have
            if rec is None:
                rec = {'source': 'none', 'v': LOOKUP_VERSION}
            cache.update(results, name, rec)
            what = 'instrumental' if rec.get('instrumental') else (f"{len(rec.get('text', ''))} chars" if rec.get('text') else 'not found')
            print(f"[{i}/{len(pending)}] {r['Artist'][:28]} - {r['Track'][:34]}  {what}", flush=True)
        except RateLimited as e:
            # not the track's fault: record nothing, so it is not counted as a try, and stop until the next run
            print(f"[{i}/{len(pending)}] LRCLIB is throttling requests ({e}). Stopping here; run again later to carry on.", flush=True)
            save(results, cache)
            raise SystemExit(2)
        except Exception as e:
            cache.update(results, name, {'error': str(e)[:150]})
            print(f"[{i}/{len(pending)}] ERROR {r['Artist'][:28]} - {r['Track'][:34]}: {e}", flush=True)
        time.sleep(PAUSE)
        if i % 20 == 0 or i == len(pending):
            save(results, cache)
    if not pending:
        save(results, cache)
    print('saved', OUT_PATH, flush=True)


if __name__ == '__main__':
    main()
