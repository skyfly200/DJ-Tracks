"""Look up release date, artist location and influences from MusicBrainz. Writes analysis_metadata.json (resumable).

MusicBrainz asks for max 1 request/second and an identifying User-Agent (generic name used here).
Usage:
    python analyze_metadata.py --limit 5    # test
    python analyze_metadata.py              # all tracks
"""
import argparse, csv, json, os, re, time, urllib.parse, urllib.request, urllib.error
from cache_utils import Cache

MUSIC_DIR = r'E:\DJ Library\DJ Tracks'
CSV_PATH = os.path.join(MUSIC_DIR, 'subgenre_sample.csv')
OUT_PATH = os.path.join(MUSIC_DIR, 'analysis_metadata.json')
BASE = 'https://musicbrainz.org/ws/2'
UA = 'DJLibraryDashboard/0.1 (local analysis script)'
_last = [0.0]


def get(path, params):
    wait = 1.1 - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    params = dict(params, fmt='json')
    url = f"{BASE}/{path}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'application/json'})
    for attempt in (1, 2, 3):
        try:
            _last[0] = time.time()
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except (urllib.error.URLError, urllib.error.HTTPError) as e:
            if attempt == 3:
                raise
            time.sleep(5 * attempt)


def primary_artist(artist):
    return re.split(r',\s*| & | feat\.? ', artist)[0].strip()


def artist_info(name, cache):
    if name in cache:
        return cache[name]
    info = {'country': None, 'area': None, 'influences': [], 'mbid': None}
    try:
        res = get('artist', {'query': f'artist:"{name}"', 'limit': 1})
        arts = res.get('artists', [])
        if arts and arts[0].get('score', 0) >= 90:
            a = arts[0]
            info['mbid'] = a.get('id')
            info['country'] = a.get('country')
            info['area'] = (a.get('area') or {}).get('name')
            full = get(f"artist/{info['mbid']}", {'inc': 'artist-rels'})
            infl = []
            for rel in full.get('relations', []):
                if rel.get('type') == 'influenced by' and rel.get('artist'):
                    infl.append(rel['artist'].get('name'))
            info['influences'] = sorted(set(x for x in infl if x))[:15]
    except Exception as e:
        info['error'] = str(e)[:150]
    cache[name] = info
    return info


def clean_title(t):
    t = re.sub(r'\s*[\(\[][^\)\]]*(official|video|audio|lyric|visuali|remaster|edit|version|mix)[^\)\]]*[\)\]]', '', t, flags=re.I)
    return t.strip().strip('"').strip()


def recording_info(artist, title):
    title = clean_title(title)
    q = f'recording:"{title}" AND artist:"{artist}"'
    res = get('recording', {'query': q, 'limit': 1})
    recs = res.get('recordings', [])
    if not recs or recs[0].get('score', 0) < 85:
        return {'release_date': None, 'matched_title': None}
    r = recs[0]
    return {'release_date': r.get('first-release-date') or None, 'matched_title': r.get('title')}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--refresh', action='store_true', help='redo every track, ignoring cached results')
    args = ap.parse_args()
    with open(CSV_PATH, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    data = json.load(open(OUT_PATH, encoding='utf-8')) if os.path.exists(OUT_PATH) else {'tracks': {}, 'artists': {}}
    cache = Cache('analysis_metadata.json')
    todo = set(cache.pending([r['File'] for r in rows if r['Subgenre'] != 'Unclassified'], data['tracks'], lambda n: True, args.refresh))
    pending = [r for r in rows if r['File'] in todo]
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(pending)} track(s) to look up ({cache.complete_count([r['File'] for r in rows], data['tracks'])} already complete)" + (" [refresh]" if args.refresh else ""), flush=True)
    for i, r in enumerate(pending, 1):
        artist = primary_artist(r['Artist'])
        title = r['Track']
        try:
            rec = recording_info(artist, title)
            art = artist_info(artist, data['artists'])
            cache.update(data['tracks'], r['File'], {'release_date': rec['release_date'], 'matched_title': rec['matched_title'],
                                                     'artist': artist})
            print(f"[{i}/{len(pending)}] {artist[:30]} - {title[:35]}  date={rec['release_date']}  "
                  f"country={art['country']}  influences={len(art['influences'])}", flush=True)
        except Exception as e:
            cache.update(data['tracks'], r['File'], {'error': str(e)[:150], 'artist': artist})
            print(f"[{i}/{len(pending)}] ERROR {artist} - {title}: {e}", flush=True)
        if i % 25 == 0 or i == len(pending):
            with open(OUT_PATH, 'w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False, indent=1)
            cache.save()
    print('saved', OUT_PATH, flush=True)


if __name__ == '__main__':
    main()



