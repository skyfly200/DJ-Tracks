"""Checks for analyze_lyrics.py against a fake LRCLIB (no network, no music files).

Run:  python code/tests/test_analyze_lyrics.py   (or  python -m pytest code/tests/test_analyze_lyrics.py)
"""
import io, json, os, sys, tempfile, urllib.error, urllib.parse

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'app'))
import analyze_lyrics as al
import cache_utils

al.time.sleep = lambda s: None          # no pauses or back-off waits in tests

SONGS = {   # (artist, title) that the fake LRCLIB knows
    ('armin van buuren', 'what took you so long'): 'Armin van Buuren',
    ('tipper', 'furlong'): 'Tipper',
    ('the beatles', 'dear prudence'): 'The Beatles',
    ('edward sharpe and the magnetic zeros', 'if i were free'): 'Edward Sharpe and the Magnetic Zeros',
    ('gwen stefani', 'hollaback girl'): 'Gwen Stefani',
    ('doechii', 'nissan altima'): 'Doechii',
    ('kid cudi', 'dat new new'): 'Kid Cudi',
}


def rec(artist, title):
    return {'artistName': artist, 'trackName': title, 'plainLyrics': 'la la la\n' * 10, 'duration': 200}


class FakeLRCLIB:
    """Answers /get and /search like LRCLIB. `throttle` = how many 429s to give first."""

    def __init__(self, throttle=0, throttle_search_only=False):
        self.calls, self.throttle, self.search_only = [], throttle, throttle_search_only

    def __call__(self, req, timeout=None):
        url = req.full_url
        self.calls.append(url)
        path, _, qs = url.partition('?')
        q = {k: v[0] for k, v in urllib.parse.parse_qs(qs).items()}
        if self.throttle and (path.endswith('/search') or not self.search_only):
            self.throttle -= 1
            raise urllib.error.HTTPError(url, 429, 'Too Many Requests', {}, None)
        if path.endswith('/get'):
            hit = SONGS.get((al.norm(q.get('artist_name')), al.norm(q.get('track_name'))))
            if not hit:
                raise urllib.error.HTTPError(url, 404, 'Not Found', {}, None)
            return io.BytesIO(json.dumps(rec(hit, q['track_name'])).encode())
        # /search: by track_name, or free text q matched on the title
        words = al.norm(q.get('track_name') or q.get('q'))
        out = [rec(a, t) for (_, t), a in SONGS.items() if al.norm(t) == words or (q.get('q') and al.norm(t) in words)]
        return io.BytesIO(json.dumps(out).encode())


def run(fake, artist, title, filename=''):
    al.urllib.request.urlopen = fake
    return al.lookup(artist, title, None, filename)


def test_messy_tags_are_found():
    cases = [
        ('Armin van Buuren, Gryffin', 'What Took You So Long (ASOT 1165) [Tune Of The Week]', ''),   # unknown bracket tags
        ('Tippermusic', 'Tipper - Furlong', ''),                                                     # channel as artist
        ('Unknown Artist', 'The Beatles- Dear Prudence', 'The Beatles- Dear Prudence.mp3'),         # no space before the dash
        ('Unknown Artist', 'If I Were Free | Edward Sharpe and The Magnetic Zeros', ''),            # 'Title | Artist'
        ('Hollaback Girl', '', 'Hollaback Girl - Gwen Stefani.mp3'),                                 # empty title, 'Title - Artist' file
        ('Trap City', 'Doechii - Nissan Altima (Whethan Remix)', ''),                                # uploader channel + remix tag
        ('Kid Cudi', 'Kid Cudi  - Dat New New - Dirty', ''),                                         # trailing ' - Dirty'
    ]
    for artist, title, fn in cases:
        got = run(FakeLRCLIB(), artist, title, fn)
        assert got and got['text'], f'not found: {artist} / {title}'


def test_instrumental_with_no_entry_is_not_found():
    fake = FakeLRCLIB()
    assert run(fake, 'Bad Snacks', 'teeth', 'Bad Snacks - teeth [rjAkucKHmdo].mp3') is None
    assert len(fake.calls) <= al.MAX_GETS + 6


def test_throttled_search_is_retried_not_saved_as_missing():
    # before the fix a 429 from /search was swallowed and the track saved as {'source': 'none'}
    fake = FakeLRCLIB(throttle=2, throttle_search_only=True)
    got = run(fake, 'Armin van Buuren', 'What Took You So Long (Extended)', '')
    assert got and got['text']


def test_persistent_throttling_raises():
    fake = FakeLRCLIB(throttle=99)
    try:
        run(fake, 'Bad Snacks', 'teeth')
    except al.RateLimited:
        return
    raise AssertionError('expected RateLimited')


def test_older_misses_get_fresh_tries():
    with tempfile.TemporaryDirectory() as d:
        cache_utils.ATTEMPTS_PATH = os.path.join(d, 'analysis_attempts.json')
        with open(cache_utils.ATTEMPTS_PATH, 'w') as f:
            json.dump({'analysis_lyrics.json': {'old.mp3': 3, 'new.mp3': 3, 'err.mp3': 3}}, f)
        results = {'old.mp3': {'source': 'none'}, 'new.mp3': {'source': 'none', 'v': al.LOOKUP_VERSION},
                   'err.mp3': {'error': 'x'}, 'done.mp3': {'source': 'lrclib', 'text': 'words'}}
        cache = cache_utils.Cache('analysis_lyrics.json')
        files = list(results)
        assert cache.pending(files, results) == []          # all three gave up: this is what the user saw
        assert al.retry_older_misses(cache, results) == 1
        assert cache.pending(files, results) == ['old.mp3']


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name)
