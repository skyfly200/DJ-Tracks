"""Album art: find tracks without a proper cover, look the cover up and embed it in the audio file. Writes analysis_art.json.

What is in each file now decides what happens:
  none        no picture at all                       -> looked up and embedded
  thumbnail   a wide picture (the YouTube video frame yt-dlp embeds at download)
              -> kept, unless "replace video thumbnails" is on (dashboard toggle, art_settings.json, or --replace-thumbnails)
  cover       a square-ish picture                    -> always kept (only --force replaces it)

Covers come from Deezer, then iTunes, then MusicBrainz + Cover Art Archive. None needs a key; only the artist and title are sent.
A result has to agree on both the title and the artist, so a cover is never taken from a different song.

The picture is written as a standard front cover (ID3 APIC for MP3, covr for M4A, a FLAC picture block, METADATA_BLOCK_PICTURE for
Ogg/Opus) so rekordbox, Serato, Traktor, players and phones all show it. Writing goes to a copy that is checked and then swapped in, so
a crash never leaves a half-written file. All other tags are left as they are, and so is the file's modified time.
A picture that gets replaced is saved to art_backup/ first; --restore puts every backed-up picture back.

The app shows small copies from art/ (written for every track that has a picture, including the ones already there).

Each entry: {'art': 'cover'|'thumbnail'|'none', 'source': 'file'|'deezer'|'itunes'|'musicbrainz'|'none', 'thumb': 'art/<hash>.jpg',
             'size': [w, h], 'matched': 'Artist - Title', 'replaced': 'none'|'thumbnail'|'cover', 'backup': 'art_backup/..', 'stamp': [bytes, mtime]}
A track with no picture that nothing was found for is {'art': 'none', 'source': 'none', 'v': LOOKUP_VERSION}: incomplete, retried up to 3 times.

Usage:
    python analyze_art.py --limit 5               # test on a few tracks
    python analyze_art.py                         # every track that needs a cover
    python analyze_art.py --replace-thumbnails    # also swap YouTube video frames for real covers
    python analyze_art.py --dry-run               # look up and report, change no files
    python analyze_art.py --restore               # put back every picture this step replaced
"""
import argparse, base64, csv, hashlib, io, json, os, re, shutil, struct, time, urllib.error, urllib.parse, urllib.request

import cache_utils
from cache_utils import Cache
import analyze_lyrics as al

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis_art.json')
SETTINGS_PATH = os.path.join(MUSIC_DIR, 'art_settings.json')
THUMB_DIR = 'art'                 # inside MUSIC_DIR; served by the dashboard server
BACKUP_DIR = 'art_backup'
UA = 'dj-library-art/1.0'
LOOKUP_VERSION = 1                # bump when the lookup gets better: 'not found' entries from an older lookup get a fresh set of tries
AUDIO_EXT = ('.mp3', '.m4a', '.mp4', '.aac', '.flac', '.ogg', '.opus')
WIDE = 1.4                        # width / height at or above this is a video frame, not a cover (16:9 = 1.78, 4:3 = 1.33)
MIN_SIDE = 250                    # smallest cover worth embedding, in pixels
MAX_BYTES = 6 * 1024 * 1024
THUMB_PX = 256

# per-source pause between requests: Deezer allows 50 per 5 s, iTunes about 20 a minute, MusicBrainz 1 a second
PAUSE = {'deezer': 0.25, 'itunes': 3.1, 'musicbrainz': 1.1, 'coverartarchive': 0.5}
_last = {}


class RateLimited(Exception):
    """A service kept throttling after backing off. The run stops; nothing is recorded for the track."""


BACKOFF = [2, 5, 15, 30]


def _pace(service):
    wait = PAUSE.get(service, 0.5) - (time.time() - _last.get(service, 0))
    if wait > 0:
        time.sleep(wait)
    _last[service] = time.time()


def http_get(url, service, accept='application/json'):
    """GET bytes. 404 -> None. 429/503 (and 403 from iTunes, which it uses for throttling) are retried with a back-off and raise
    RateLimited if they persist, so a throttled lookup is never saved as 'not found'."""
    for wait in BACKOFF + [None]:
        _pace(service)
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': accept})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read(MAX_BYTES + 1)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            throttled = e.code in (429, 503) or e.code >= 500 or (service == 'itunes' and e.code == 403)
            if not throttled:
                raise
            if wait is None:
                raise RateLimited(f'{service} answered {e.code} {len(BACKOFF) + 1} times in a row') from e
            ra = e.headers.get('Retry-After') if e.headers else None
            time.sleep(float(ra) if ra and ra.isdigit() else wait)


def http_json(url, service):
    for wait in BACKOFF + [None]:
        body = http_get(url, service)
        if body is None:
            return None
        data = json.loads(body.decode('utf-8'))
        # Deezer reports its quota inside a 200 answer
        if isinstance(data, dict) and isinstance(data.get('error'), dict) and data['error'].get('code') == 4:
            if wait is None:
                raise RateLimited('deezer quota exceeded')
            time.sleep(wait)
            continue
        return data


# ---------------------------------------------------------------- images

def image_info(data):
    """(mime, width, height) from a JPEG or PNG header, or None if it is neither. No imaging library needed."""
    if not data:
        return None
    if data[:8] == b'\x89PNG\r\n\x1a\n' and len(data) >= 24:
        w, h = struct.unpack('>II', data[16:24])
        return 'image/png', w, h
    if data[:2] == b'\xff\xd8':
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7 or marker == 0xFF:
                i += 1 if marker == 0xFF else 2
                continue
            seg = struct.unpack('>H', data[i + 2:i + 4])[0]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                h, w = struct.unpack('>HH', data[i + 5:i + 9])
                return 'image/jpeg', w, h
            i += 2 + seg
        return 'image/jpeg', 0, 0
    return None


def kind_of(data):
    info = image_info(data)
    if not info:
        return 'cover'                       # an unreadable picture is still the owner's picture: never treat it as missing
    _, w, h = info
    return 'thumbnail' if w and h and w / h >= WIDE else 'cover'


def good_cover(data):
    """A downloaded cover we are willing to embed: a JPEG or PNG, square-ish, at least MIN_SIDE pixels."""
    info = image_info(data)
    if not info or len(data) > MAX_BYTES:
        return False
    _, w, h = info
    return w >= MIN_SIDE and h >= MIN_SIDE and 0.8 <= w / h <= 1.25


# ---------------------------------------------------------------- reading and writing pictures in audio files

def _ext(path):
    return os.path.splitext(path)[1].lower()


def picture_of(path):
    """The front cover (or else the first picture) embedded in the file, as bytes, or None."""
    import mutagen
    ext = _ext(path)
    if ext == '.mp3':
        from mutagen.id3 import ID3, ID3NoHeaderError
        try:
            pics = ID3(path).getall('APIC')
        except ID3NoHeaderError:
            return None
        pics.sort(key=lambda p: p.type != 3)
        return bytes(pics[0].data) if pics else None
    f = mutagen.File(path)
    if f is None:
        return None
    if ext in ('.m4a', '.mp4', '.aac'):
        covr = (f.tags or {}).get('covr') if f.tags is not None else None
        return bytes(covr[0]) if covr else None
    if ext == '.flac':
        pics = sorted(f.pictures, key=lambda p: p.type != 3)
        return bytes(pics[0].data) if pics else None
    if ext in ('.ogg', '.opus'):
        from mutagen.flac import Picture
        blocks = (f.tags or {}).get('metadata_block_picture') or []
        pics = [Picture(base64.b64decode(b)) for b in blocks]
        pics.sort(key=lambda p: p.type != 3)
        return bytes(pics[0].data) if pics else None
    return None


def _write_picture(path, data, mime):
    """Put `data` in as the front cover, replacing any front cover (and, for formats with a single cover slot, the cover)."""
    import mutagen
    ext = _ext(path)
    if ext == '.mp3':
        from mutagen.id3 import ID3, APIC, ID3NoHeaderError
        try:
            tags = ID3(path)
            version = 3 if tags.version[1] <= 3 else 4
        except ID3NoHeaderError:
            tags, version = ID3(), 3
        for p in tags.getall('APIC'):
            if p.type in (0, 3):             # front cover, or 'other' (what yt-dlp writes on some versions)
                del tags[p.HashKey]
        tags.add(APIC(encoding=3, mime=mime, type=3, desc='Cover', data=data))
        tags.save(path, v2_version=version)
        return
    f = mutagen.File(path)
    if ext in ('.m4a', '.mp4', '.aac'):
        from mutagen.mp4 import MP4Cover
        if f.tags is None:
            f.add_tags()
        f.tags['covr'] = [MP4Cover(data, imageformat=MP4Cover.FORMAT_PNG if mime == 'image/png' else MP4Cover.FORMAT_JPEG)]
        f.save()
        return
    from mutagen.flac import Picture
    _, w, h = image_info(data) or (mime, 0, 0)
    pic = Picture()
    pic.type, pic.mime, pic.desc, pic.data, pic.width, pic.height, pic.depth = 3, mime, 'Cover', data, w, h, 24
    if ext == '.flac':
        keep = [p for p in f.pictures if p.type != 3]
        f.clear_pictures()
        for p in keep + [pic]:
            f.add_picture(p)
        f.save()
        return
    if ext in ('.ogg', '.opus'):
        if f.tags is None:
            f.add_tags()
        old = [Picture(base64.b64decode(b)) for b in (f.tags.get('metadata_block_picture') or [])]
        f.tags['metadata_block_picture'] = [base64.b64encode(p.write()).decode('ascii') for p in old if p.type != 3] + \
                                           [base64.b64encode(pic.write()).decode('ascii')]
        f.save()
        return
    raise ValueError(f'cannot embed art in {ext} files')


def embed(path, data):
    """Embed safely: write into a copy beside the file, read it back, then swap it in. Keeps the file's modified time."""
    mime = (image_info(data) or ('image/jpeg',))[0]
    st = os.stat(path)
    tmp = path + '.art.tmp' + _ext(path)
    shutil.copyfile(path, tmp)
    try:
        _write_picture(tmp, data, mime)
        if picture_of(tmp) != data:
            raise IOError('the cover did not read back after writing')
        os.utime(tmp, (st.st_atime, st.st_mtime))
        os.replace(tmp, path)               # on Windows this fails if the file is open elsewhere: the track is retried next run
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


# ---------------------------------------------------------------- small copies for the app, and backups

def _hash(b):
    return hashlib.sha1(b).hexdigest()[:16]


def save_thumb(data):
    """A small copy of the picture for the dashboard rows and the decks, named by content so the browser cache never shows a stale one."""
    name = _hash(data)
    os.makedirs(os.path.join(MUSIC_DIR, THUMB_DIR), exist_ok=True)
    for ext in ('.jpg', '.png'):
        rel = f'{THUMB_DIR}/{name}{ext}'
        if os.path.exists(os.path.join(MUSIC_DIR, rel)):
            return rel
    try:
        from PIL import Image
        im = Image.open(io.BytesIO(data))
        im.thumbnail((THUMB_PX * 2, THUMB_PX))   # wide video frames keep their shape; the app crops them square
        out = io.BytesIO()
        im.convert('RGB').save(out, 'JPEG', quality=85)
        body, ext = out.getvalue(), '.jpg'
    except Exception:                       # no Pillow (or an odd image): use the picture as it is
        body, ext = data, '.png' if (image_info(data) or ('',))[0] == 'image/png' else '.jpg'
    rel = f'{THUMB_DIR}/{name}{ext}'
    tmp = os.path.join(MUSIC_DIR, rel) + '.%d.tmp' % os.getpid()
    with open(tmp, 'wb') as f:
        f.write(body)
    os.replace(tmp, os.path.join(MUSIC_DIR, rel))
    return rel


def backup(name, data):
    os.makedirs(os.path.join(MUSIC_DIR, BACKUP_DIR), exist_ok=True)
    ext = '.png' if (image_info(data) or ('',))[0] == 'image/png' else '.jpg'
    rel = f'{BACKUP_DIR}/{_hash(name.encode("utf-8"))}{ext}'
    with open(os.path.join(MUSIC_DIR, rel), 'wb') as f:
        f.write(data)
    return rel


# ---------------------------------------------------------------- lookup

def _strip(s):
    return al.norm(re.sub(r'\s*(\([^\)]*\)|\[[^\]]*\])', ' ', s or ''))


def pairs_of(artist, title, filename=''):
    """(artist, title) readings of messy tags. Uses the lyrics step's parser when it has one."""
    if hasattr(al, 'candidates'):
        return al.candidates(artist, title, filename)
    out = []
    if al.norm(artist) not in ('', 'unknown artist', 'unknown', 'na') and title:
        out.append((artist, title))
    m = re.match(r'\s*(.+?)\s*[-–]\s+(.+)$', al.clean_title(title or ''))
    if m:
        out += [(m.group(1), m.group(2)), (m.group(2), m.group(1))]
    return out


class Want:
    """What a search result has to match: one of our title readings and one of the credited artists."""

    def __init__(self, artist, title):
        self.titles = al.title_variants(artist, title)            # most exact first
        self.keys = [al.norm(t) for t in self.titles]
        self.bare = {_strip(t) for t in self.titles} - {''}
        self.artists = {al.norm(a) for a in al.artists_of(artist)} - {''}

    def score(self, artist, title):
        """Lower is better; None = not the same song. An exact title beats a title that only matches without its brackets."""
        an = al.norm(artist)
        if not an or not any(a in an or an in a for a in self.artists):
            return None
        t = al.norm(title)
        if t in self.keys:
            return self.keys.index(t)
        if _strip(title) in self.bare:
            return len(self.keys)
        return None


def _best(hits, want):
    """hits: (artist, title, image url, label). The best-scoring hit, or None."""
    best = None
    for h in hits:
        s = want.score(h[0], h[1])
        if s is not None and h[2] and (best is None or s < best[0]):
            best = (s, h)
    return best[1] if best else None


def deezer(artist, title, want):
    hits = []
    for q in (f'artist:"{artist}" track:"{want.titles[-1]}"', f'{artist} {want.titles[-1]}'):
        res = http_json('https://api.deezer.com/search?' + urllib.parse.urlencode({'q': q, 'limit': 15}), 'deezer') or {}
        for r in res.get('data') or []:
            alb = r.get('album') or {}
            hits.append(((r.get('artist') or {}).get('name'), r.get('title'), alb.get('cover_xl') or alb.get('cover_big'),
                         alb.get('title')))
        hit = _best(hits, want)
        if hit:
            return hit
    return None


def itunes(artist, title, want):
    res = http_json('https://itunes.apple.com/search?' + urllib.parse.urlencode(
        {'term': f'{artist} {want.titles[-1]}', 'media': 'music', 'entity': 'song', 'limit': 15}), 'itunes') or {}
    hits = [(r.get('artistName'), r.get('trackName'), (r.get('artworkUrl100') or '').replace('100x100bb', '1000x1000bb'),
             r.get('collectionName')) for r in res.get('results') or []]
    return _best(hits, want)


def musicbrainz(artist, title, want):
    q = f'recording:"{want.titles[-1]}" AND artist:"{artist}"'
    res = http_json('https://musicbrainz.org/ws/2/recording?' + urllib.parse.urlencode({'query': q, 'limit': 8, 'fmt': 'json'}),
                    'musicbrainz') or {}
    for rec in res.get('recordings') or []:
        credit = ' '.join(c.get('name', '') + c.get('joinphrase', '') for c in rec.get('artist-credit') or [])
        if rec.get('score', 0) < 85 or want.score(credit, rec.get('title')) is None:
            continue
        releases = sorted(rec.get('releases') or [], key=lambda r: (r.get('status') != 'Official',
                                                                    ((r.get('release-group') or {}).get('primary-type') or '') not in ('Album', 'Single', 'EP')))
        for rel in releases[:3]:
            for url in (f"https://coverartarchive.org/release/{rel['id']}/front-500",
                        f"https://coverartarchive.org/release-group/{(rel.get('release-group') or {}).get('id')}/front-500"):
                if url.endswith('/None/front-500'):
                    continue
                img = http_get(url, 'coverartarchive', accept='image/*')
                if img and good_cover(img):
                    return (credit, rec.get('title'), url, rel.get('title'), img)
    return None


SOURCES = [('deezer', deezer), ('itunes', itunes), ('musicbrainz', musicbrainz)]


def lookup(artist, title, filename=''):
    """Find a cover. Returns {'data', 'source', 'matched', 'album', 'url'} or None. Each source is tried with each reading of the tags."""
    pairs = pairs_of(artist, title, filename)[:3]
    for source, fn in SOURCES:
        for a, t in pairs:
            want = Want(a, t)
            if not want.titles or not want.artists:
                continue
            hit = fn(al.artists_of(a)[-1] if len(al.artists_of(a)) > 1 else a, t, want)
            if not hit:
                continue
            data = hit[4] if len(hit) > 4 else http_get(hit[2], source, accept='image/*')
            if data and good_cover(data):
                return {'data': data, 'source': source, 'matched': f'{hit[0]} - {hit[1]}', 'album': hit[3], 'url': hit[2]}
    return None


# ---------------------------------------------------------------- the run

def load_settings():
    try:
        with open(SETTINGS_PATH, encoding='utf-8') as f:
            return {'replaceThumbnails': bool(json.load(f).get('replaceThumbnails'))}
    except Exception:
        return {'replaceThumbnails': False}


def save_settings(st):
    tmp = SETTINGS_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump({'replaceThumbnails': bool(st.get('replaceThumbnails'))}, f)
    os.replace(tmp, SETTINGS_PATH)


def stamp(path):
    st = os.stat(path)
    return [st.st_size, int(st.st_mtime)]


def plan(name, entry, path, replace_thumbs, force, refresh, attempts):
    """Decide what to do with one file without touching the network. Returns (action, picture bytes or None, kind):
    'skip' (entry is current), 'scan' (record what is in the file), or 'lookup' (find and embed a cover)."""
    if entry and not refresh and not force and isinstance(entry, dict) and entry.get('stamp') == stamp(path) and 'error' not in entry:
        kind = entry.get('art')
        if kind == 'none':
            gave_up = attempts >= cache_utils.MAX_ATTEMPTS
            return ('skip' if gave_up else 'lookup'), None, kind
        if kind == 'thumbnail' and replace_thumbs and entry.get('tried') != LOOKUP_VERSION:
            return 'lookup', picture_of(path), kind
        return 'skip', None, kind
    data = picture_of(path)
    kind = 'none' if data is None else kind_of(data)
    if kind == 'none' or force or (kind == 'thumbnail' and replace_thumbs):
        if not (refresh or force) and kind == 'none' and attempts >= cache_utils.MAX_ATTEMPTS and entry and entry.get('art') == 'none':
            return 'skip', data, kind
        if not (refresh or force) and kind == 'thumbnail' and entry and entry.get('tried') == LOOKUP_VERSION and entry.get('stamp') == stamp(path):
            return 'skip', data, kind
        return 'lookup', data, kind
    return 'scan', data, kind


def record_file(name, path, data, kind, extra=None):
    e = {'art': kind, 'source': 'file' if data else 'none', 'stamp': stamp(path)}
    if data:
        info = image_info(data)
        e['thumb'] = save_thumb(data)
        if info:
            e['size'] = [info[1], info[2]]
    if extra:
        e.update(extra)
    return e


def retry_older_misses(cache, results):
    n = 0
    for name, v in results.items():
        if isinstance(v, dict) and v.get('art') == 'none' and v.get('v', 0) < LOOKUP_VERSION and cache.attempts.pop(name, None):
            n += 1
    return n


def save(results, cache):
    tmp = OUT_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(results, f, ensure_ascii=False)
    os.replace(tmp, OUT_PATH)
    cache.save()


def restore(results):
    n = 0
    for name, e in list(results.items()):
        if not isinstance(e, dict) or not e.get('backup'):
            continue
        path = os.path.join(MUSIC_DIR, name)
        bpath = os.path.join(MUSIC_DIR, e['backup'])
        if not (os.path.exists(path) and os.path.exists(bpath)):
            continue
        with open(bpath, 'rb') as f:
            data = f.read()
        embed(path, data)
        results[name] = record_file(name, path, data, kind_of(data), {'restored': True})
        n += 1
        print(f'restored {name}', flush=True)
    return n


def track_rows():
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        return {r['File']: r for r in csv.DictReader(f)}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0, help='look up at most N tracks')
    ap.add_argument('--refresh', action='store_true', help='re-read every file and look up again any that still lack a cover')
    ap.add_argument('--replace-thumbnails', action='store_true', help='also replace YouTube video frames with a real cover')
    ap.add_argument('--force', action='store_true', help='replace every picture, even a real cover (the old one is backed up)')
    ap.add_argument('--dry-run', action='store_true', help='look up and report, but change no audio files')
    ap.add_argument('--restore', action='store_true', help='put back every picture this step replaced, from art_backup/')
    args = ap.parse_args(argv)

    rows = track_rows()
    results = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {}
    cache = Cache('analysis_art.json')
    if args.restore:
        print(f'restored {restore(results)} picture(s)', flush=True)
        save(results, cache)
        return 0
    replace_thumbs = args.replace_thumbnails or load_settings()['replaceThumbnails']
    reset = retry_older_misses(cache, results)
    if reset:
        print(f'{reset} track(s) not found by an older lookup get a fresh set of tries', flush=True)

    # 1. read every file's tags (local and quick; files unchanged since the last run are skipped)
    todo, scanned = [], 0
    for name in rows:
        path = os.path.join(MUSIC_DIR, name)
        if not os.path.exists(path) or not name.lower().endswith(AUDIO_EXT):
            continue
        try:
            action, data, kind = plan(name, results.get(name), path, replace_thumbs, args.force, args.refresh, cache.attempts.get(name, 0))
        except Exception as e:
            results[name] = {'error': f'could not read the tags: {e}'[:150]}
            cache.attempts[name] = cache.attempts.get(name, 0) + 1
            continue
        if action == 'scan' or (action == 'lookup' and results.get(name, {}).get('stamp') != stamp(path)):
            results[name] = record_file(name, path, data, kind)       # what is there now, so the app shows it even before a lookup
            scanned += 1
        if action == 'lookup':
            todo.append((name, data, kind))
    counts = {}
    for v in results.values():
        if isinstance(v, dict) and v.get('art'):
            counts[v['art']] = counts.get(v['art'], 0) + 1
    print(f"art in files: {counts.get('cover', 0)} cover(s), {counts.get('thumbnail', 0)} video thumbnail(s), {counts.get('none', 0)} none"
          + f" · re-read {scanned} file(s)", flush=True)
    if args.limit:
        todo = todo[:args.limit]
    what = 'with no art' + (', or a video thumbnail' if replace_thumbs else '') + (', or any art [force]' if args.force else '')
    print(f'{len(todo)} track(s) to look up ({what})' + (' [refresh]' if args.refresh else '') + (' [dry run]' if args.dry_run else ''), flush=True)

    found = 0
    for i, (name, old, kind) in enumerate(todo, 1):
        r = rows[name]
        path = os.path.join(MUSIC_DIR, name)
        label = f"{r.get('Artist', '')[:28]} - {r.get('Track', '')[:34]}"
        try:
            hit = lookup(r.get('Artist', ''), r.get('Track', ''), name)
            if hit and args.dry_run:
                print(f'[{i}/{len(todo)}] {label}  would embed {hit["source"]}: {hit["matched"]}', flush=True)
                continue
            if hit:
                extra = {'source': hit['source'], 'matched': hit['matched'], 'album': hit.get('album'), 'replaced': kind, 'v': LOOKUP_VERSION}
                if old is not None:
                    extra['backup'] = backup(name, old)
                embed(path, hit['data'])
                results[name] = record_file(name, path, hit['data'], 'cover', extra)
                cache.attempts.pop(name, None)
                found += 1
                print(f'[{i}/{len(todo)}] {label}  {hit["source"]}: {hit["matched"]}', flush=True)
            elif kind == 'none':
                if not args.dry_run:
                    results[name] = {'art': 'none', 'source': 'none', 'v': LOOKUP_VERSION, 'stamp': stamp(path)}
                    cache.attempts[name] = cache.attempts.get(name, 0) + 1
                print(f'[{i}/{len(todo)}] {label}  not found', flush=True)
            else:
                if not args.dry_run:
                    results[name] = dict(results.get(name) or record_file(name, path, old, kind), tried=LOOKUP_VERSION)
                print(f'[{i}/{len(todo)}] {label}  not found, kept the {kind}', flush=True)
        except RateLimited as e:
            print(f'[{i}/{len(todo)}] Cover lookups are being throttled ({e}). Stopping here; run again later to carry on.', flush=True)
            save(results, cache)
            return 2
        except Exception as e:
            # a failure (file open in another program, network error) never replaces what we knew about the file
            prev = results.get(name) if isinstance(results.get(name), dict) else {}
            results[name] = dict(prev, error=str(e)[:150]) if prev.get('art') != 'none' else {'error': str(e)[:150]}
            cache.attempts[name] = cache.attempts.get(name, 0) + 1
            print(f'[{i}/{len(todo)}] ERROR {label}: {e}', flush=True)
        if i % 20 == 0 and not args.dry_run:
            save(results, cache)
    if not args.dry_run:
        save(results, cache)
    print(f'embedded {found} cover(s) · saved {OUT_PATH}', flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
