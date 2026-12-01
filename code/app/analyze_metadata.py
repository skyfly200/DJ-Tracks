"""Fill release date, country and genre/influence gaps from MusicBrainz. Writes analysis_metadata.json (resumable).

For each track it looks up:
  recording  first release date (falls back to the earliest release), the countries it was released in, tags
  artist     country (falls back to the area's country code, then to where the recordings were released),
             area, "influenced by" relations (falls back to nothing: genres are stored separately), genres and tags

Rules:
  * Existing values are never overwritten. A re-run only fills what is still empty, and a failed lookup keeps the old result.
  * MusicBrainz allows 1 request per second and wants an identifying User-Agent (a generic one is used, no personal details).
    If it keeps answering 503 / 429 the run stops without counting a try against the track; run it again later.
  * Entries carry a version (METADATA_VERSION). Entries from an older lookup are re-checked once to fill the new fields.
  * --write-tags copies the results into the mp3 tags, again only into fields that are empty there:
    TDRC (year), TXXX:COUNTRY, TXXX:MB_GENRES. The genre (TCON) is left to track_metadata.py.

Usage:
    python analyze_metadata.py --dry-run --limit 5   # look up and print what would be filled, save nothing
    python analyze_metadata.py --limit 5             # test
    python analyze_metadata.py                       # every track that still has gaps
    python analyze_metadata.py --refresh             # look everything up again (old values are still kept)
    python analyze_metadata.py --write-tags          # also fill empty mp3 tags
"""
import argparse, csv, json, os, re, time, unicodedata, urllib.error, urllib.parse, urllib.request
from collections import Counter

from cache_utils import Cache, METADATA_VERSION

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis_metadata.json')
BASE = 'https://musicbrainz.org/ws/2'
UA = 'DJLibraryDashboard/0.2 (local analysis script)'
PAUSE = 1.1                       # seconds between requests (MusicBrainz: at most 1 per second)
NOT_A_COUNTRY = {'XW', 'XE', 'XU', 'XG', 'XK'}   # worldwide / Europe / unknown markets: not a place to report
MAX_GENRES = 8
_last = [0.0]


class Throttled(Exception):
    """MusicBrainz keeps refusing (503/429). The run stops; the track is not charged a try."""


def get(path, params):
    wait = PAUSE - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    url = f"{BASE}/{path}?{urllib.parse.urlencode(dict(params, fmt='json'))}"
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'application/json'})
    for attempt in (1, 2, 3):
        try:
            _last[0] = time.time()
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (429, 503):
                if attempt == 3:
                    raise Throttled(f'HTTP {e.code}')
                try:
                    delay = float(e.headers.get('Retry-After', 0)) if e.headers else 0
                except ValueError:
                    delay = 0
                time.sleep(max(delay, 5 * attempt))
            elif attempt == 3 or 400 <= e.code < 500:
                raise
            else:
                time.sleep(5 * attempt)
        except urllib.error.URLError:
            if attempt == 3:
                raise
            time.sleep(5 * attempt)


# ---------- name cleanup and matching ----------

def primary_artist(artist):
    return re.split(r',\s*| & | feat\.? ', artist)[0].strip()


def clean_title(t):
    t = re.sub(r'\s*[\(\[][^\)\]]*(official|video|audio|lyric|visuali|remaster|edit|version|mix)[^\)\]]*[\)\]]', '', t, flags=re.I)
    t = re.sub(r'\s*[\(\[]\s*(feat\.?|ft\.?|featuring|with)\b[^\)\]]*[\)\]]', '', t, flags=re.I)
    t = re.sub(r'\s*\[[A-Za-z0-9_-]{11}\]\s*$', '', t)
    return t.strip().strip('"').strip()


def norm(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    s = re.sub(r'^the\s+', '', s.strip())
    return re.sub(r'[^a-z0-9]+', '', s)


def title_candidates(artist, title):
    """The cleaned title, then (for 'Artist - Title' style titles) the part after the dash."""
    t = clean_title(title)
    out = [t]
    m = re.match(r'^(.+?)\s+[-–]\s+(.+)$', t)
    if m and norm(m.group(1)) in (norm(artist), ''):
        out.append(m.group(2).strip())
    return [x for i, x in enumerate(out) if x and x not in out[:i]]


# ---------- result parsing (pure functions, tested with canned responses) ----------

def _iso(area):
    codes = (area or {}).get('iso-3166-1-codes') or []
    return codes[0] if codes else None


def tag_names(obj, limit=MAX_GENRES):
    """Genre names first (curated), then tags, most voted first, no duplicates."""
    names, seen = [], set()
    for key in ('genres', 'tags'):
        for t in sorted(obj.get(key) or [], key=lambda t: -(t.get('count') or 0)):
            n = (t.get('name') or '').strip().lower()
            if n and t.get('count', 1) > 0 and n not in seen:
                seen.add(n)
                names.append(n)
    return names[:limit]


def best_date(rec):
    d = rec.get('first-release-date')
    if d:
        return d, 'recording'
    dates = sorted(r['date'] for r in rec.get('releases') or [] if r.get('date'))
    return (dates[0], 'release') if dates else (None, None)


def release_country(rec):
    """Most common real country among the releases of a recording."""
    c = Counter()
    for r in rec.get('releases') or []:
        codes = [r.get('country')] + [_iso(e.get('area')) for e in r.get('release-events') or []]
        for code in {x for x in codes if x}:
            if code not in NOT_A_COUNTRY:
                c[code] += 1
    return c.most_common(1)[0][0] if c else None


def credit_matches(rec, artist):
    want = norm(artist)
    names = [norm(c.get('name', '')) for c in rec.get('artist-credit') or [] if isinstance(c, dict)]
    names += [norm((c.get('artist') or {}).get('name', '')) for c in rec.get('artist-credit') or [] if isinstance(c, dict)]
    return not names or any(want and (want in n or n in want) for n in names if n)


def pick_recording(recs, artist):
    for r in recs:
        if r.get('score', 0) >= 85 and credit_matches(r, artist):
            return r
    return None


def pick_artist(arts, name):
    for a in arts:
        if a.get('score', 0) < 90:
            continue
        names = {norm(a.get('name')), norm(a.get('sort-name'))} | {norm(x.get('name')) for x in a.get('aliases') or []}
        if norm(name) in names or a.get('score', 0) >= 100:
            return a
    return None


def influences_of(full):
    infl = [rel['artist'].get('name') for rel in full.get('relations', [])
            if rel.get('type') == 'influenced by' and rel.get('artist')]
    return sorted({x for x in infl if x})[:15]


# ---------- lookups ----------

def recording_info(artist, title):
    """What MusicBrainz knows about one recording. Fields it lacks are None / []."""
    out = {'matched_title': None, 'release_date': None, 'date_source': None, 'release_country': None, 'genres': []}
    for cand in title_candidates(artist, title):
        res = get('recording', {'query': f'recording:"{cand}" AND artist:"{artist}"', 'limit': 5})
        r = pick_recording(res.get('recordings', []), artist)
        if r:
            out['matched_title'] = r.get('title')
            out['release_date'], out['date_source'] = best_date(r)
            out['release_country'] = release_country(r)
            out['genres'] = tag_names(r)
            return out
    return out


def artist_info(name, cache):
    """Artist facts, cached by name. An older cached entry is refreshed but its values are kept."""
    old = cache.get(name)
    if isinstance(old, dict) and old.get('v', 0) >= METADATA_VERSION and 'error' not in old:
        return old
    info = {'v': METADATA_VERSION, 'country': None, 'area': None, 'influences': [], 'genres': [], 'mbid': None}
    res = get('artist', {'query': f'artist:"{name}"', 'limit': 5})
    a = pick_artist(res.get('artists', []), name)
    if a:
        info['mbid'] = a.get('id')
        info['area'] = (a.get('area') or {}).get('name')
        if a.get('country'):
            info['country'], info['country_source'] = a['country'], 'artist'
        elif _iso(a.get('area')):
            info['country'], info['country_source'] = _iso(a['area']), 'area'
        full = get(f"artist/{info['mbid']}", {'inc': 'artist-rels+genres+tags'})
        info['influences'] = influences_of(full)
        info['genres'] = tag_names(full)
        if not info['country'] and full.get('country'):
            info['country'], info['country_source'] = full['country'], 'artist'
        if not info['area']:
            info['area'] = (full.get('area') or {}).get('name')
    return fill(old, info) if isinstance(old, dict) else info


def fill(old, new):
    """`old` wins wherever it already has a value; `new` only fills the empty fields."""
    out = dict(new)
    for k, v in (old or {}).items():
        if k in ('error', 'v'):
            continue
        if v not in (None, '', [], {}):
            out[k] = v
    return out


def lookup(artist, title, old_track, artists):
    """The new track entry: MusicBrainz results merged under whatever the track already had."""
    rec = recording_info(artist, title)
    art = artist_info(artist, artists)
    entry = dict(rec, v=METADATA_VERSION, artist=artist)
    # the country of the artist's releases stands in only when the artist itself has none
    if not art.get('country') and rec['release_country']:
        art['country'], art['country_source'] = rec['release_country'], 'release'
    if not entry['genres'] and art.get('genres'):
        entry['genres'] = art['genres'][:MAX_GENRES]
    artists[artist] = art
    return fill(old_track, entry)


def gaps(entry, art):
    """Which of date / country / genres are still empty."""
    out = []
    if not entry.get('release_date'):
        out.append('date')
    if not (art or {}).get('country'):
        out.append('country')
    if not (entry.get('genres') or (art or {}).get('genres')):
        out.append('genres')
    return out


# ---------- tags ----------

def write_tags(path, entry, art, dry_run=False):
    """Fill empty TDRC / TXXX:COUNTRY / TXXX:MB_GENRES. Returns the names of the fields written."""
    from mutagen.id3 import ID3, TDRC, TXXX, ID3NoHeaderError
    try:
        tags = ID3(path)
    except ID3NoHeaderError:
        tags = ID3()
    wrote = []
    if entry.get('release_date') and not (tags.getall('TDRC') or tags.getall('TYER')):
        tags.add(TDRC(encoding=3, text=[entry['release_date']]))
        wrote.append('date')
    if (art or {}).get('country') and not tags.getall('TXXX:COUNTRY'):
        tags.add(TXXX(encoding=3, desc='COUNTRY', text=[art['country']]))
        wrote.append('country')
    genres = entry.get('genres') or (art or {}).get('genres')
    if genres and not tags.getall('TXXX:MB_GENRES'):
        tags.add(TXXX(encoding=3, desc='MB_GENRES', text=genres))
        wrote.append('genres')
    if wrote and not dry_run:
        tags.save(path, v2_version=3)
    return wrote


# ---------- main ----------

def save(data, cache):
    tmp = OUT_PATH + f'.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, OUT_PATH)
    cache.save()


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--refresh', action='store_true', help='look every track up again (existing values are still kept)')
    ap.add_argument('--dry-run', action='store_true', help='look up and print what would be filled; save nothing, write no tags')
    ap.add_argument('--write-tags', action='store_true', help='also fill empty date / country / genre tags in the mp3s')
    args = ap.parse_args(argv)
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    data = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    data.setdefault('tracks', {})
    data.setdefault('artists', {})
    cache = Cache('analysis_metadata.json')
    files = [r['File'] for r in rows if r['Subgenre'] != 'Unclassified']
    todo = set(cache.pending(files, data['tracks'], lambda n: True, args.refresh))
    pending = [r for r in rows if r['File'] in todo]
    if args.limit:
        pending = pending[:args.limit]
    tag = ' [dry run: nothing is saved]' if args.dry_run else (' [refresh]' if args.refresh else '')
    print(f"{len(pending)} track(s) to look up ({cache.complete_count(files, data['tracks'])} already complete){tag}", flush=True)
    artists = data['artists'] if not args.dry_run else json.loads(json.dumps(data['artists']))   # dry run works on a copy
    stopped = False
    for i, r in enumerate(pending, 1):
        artist, title = primary_artist(r['Artist']), r['Track']
        old = data['tracks'].get(r['File'])
        old = old if isinstance(old, dict) else {}
        before = set(gaps(old, artists.get(artist)))
        try:
            entry = lookup(artist, title, old, artists)
        except Throttled as e:
            print(f"MusicBrainz is throttling ({e}); stopping. Run again later. Not counted against the track.", flush=True)
            stopped = True
            break
        except Exception as e:
            print(f"[{i}/{len(pending)}] ERROR {artist} - {title}: {e}", flush=True)
            if not args.dry_run:
                cache.update(data['tracks'], r['File'], fill(old, {'error': str(e)[:150], 'artist': artist}))
            continue
        art = artists.get(artist) or {}
        after = set(gaps(entry, art))
        print(f"[{i}/{len(pending)}] {artist[:30]} - {title[:35]}  date={entry.get('release_date')}  "
              f"country={art.get('country')}  genres={len(entry.get('genres') or [])}  influences={len(art.get('influences') or [])}"
              + (f"  still missing: {', '.join(sorted(after))}" if after else '')
              + (f"  (filled: {', '.join(sorted(before - after))})" if before - after else ''), flush=True)
        if not args.dry_run:
            cache.update(data['tracks'], r['File'], entry)
            if i % 25 == 0:
                save(data, cache)
    if not args.dry_run:
        save(data, cache)
        print('saved', OUT_PATH, flush=True)
    done = data['tracks']
    miss = Counter(g for n in files if isinstance(done.get(n), dict) for g in gaps(done[n], data['artists'].get(done[n].get('artist'))))
    print(f"gaps left across {len(files)} track(s): date {miss['date']}, country {miss['country']}, genres {miss['genres']}", flush=True)
    if args.write_tags:
        n = 0
        for name in files:
            e = done.get(name)
            p = os.path.join(MUSIC_DIR, name)
            if not isinstance(e, dict) or not name.lower().endswith('.mp3') or not os.path.exists(p):
                continue
            try:
                wrote = write_tags(p, e, data['artists'].get(e.get('artist')), args.dry_run)
            except Exception as ex:
                print(f"tag error {name}: {ex}", flush=True)
                continue
            if wrote:
                n += 1
                print(f"  {'would fill' if args.dry_run else 'filled'} {', '.join(wrote)}: {name}", flush=True)
        print(f"tags {'that would be' if args.dry_run else ''} updated on {n} file(s)", flush=True)
    return 1 if stopped else 0


if __name__ == '__main__':
    raise SystemExit(main())
