"""Checks for analyze_metadata.py against a fake MusicBrainz (no network, no music files).

Run:  python code/tests/test_analyze_metadata.py   (or  python -m pytest code/tests/test_analyze_metadata.py)
"""
import csv, io, json, os, sys, tempfile, urllib.error

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'app'))
import analyze_metadata as am
import cache_utils

am.time.sleep = lambda s: None
am.PAUSE = 0

REC = {'id': 'r1', 'score': 100, 'title': 'Dear Prudence', 'artist-credit': [{'name': 'The Beatles', 'artist': {'name': 'The Beatles'}}],
       'releases': [{'date': '1968-11-22', 'country': 'GB'}, {'date': '1969', 'country': 'XW'}, {'date': '1968-11-25', 'country': 'GB'}],
       'tags': [{'name': 'rock', 'count': 5}, {'name': 'psychedelic', 'count': 9}]}
NODATE = {'id': 'r2', 'score': 95, 'title': 'Furlong', 'artist-credit': [{'name': 'Tipper'}],
          'releases': [{'date': '2008-05', 'release-events': [{'area': {'iso-3166-1-codes': ['US']}}]}]}


class FakeMB:
    def __init__(self, fail=None):
        self.calls, self.fail = [], fail

    def __call__(self, req, timeout=None):
        url = req.full_url
        self.calls.append(url)
        if self.fail:
            raise urllib.error.HTTPError(url, self.fail, 'x', {'Retry-After': '0'}, None)
        if '/recording?' in url:
            recs = [REC] if 'Prudence' in url else [NODATE] if 'Furlong' in url else []
            body = {'recordings': recs}
        elif '/artist?' in url:
            body = {'artists': [{'id': 'a1', 'score': 100, 'name': 'The Beatles', 'country': 'GB', 'area': {'name': 'United Kingdom'}}] if 'Beatles' in url else
                    [{'id': 'a2', 'score': 100, 'name': 'Tipper', 'area': {'name': 'England', 'iso-3166-1-codes': ['GB']}}] if 'Tipper' in url else []}
        elif '/artist/a1' in url:
            body = {'relations': [{'type': 'influenced by', 'artist': {'name': 'Bob Dylan'}}, {'type': 'member of band', 'artist': {'name': 'x'}}],
                    'genres': [{'name': 'rock', 'count': 3}], 'tags': []}
        else:
            body = {'relations': [], 'genres': [], 'tags': []}
        return io.BytesIO(json.dumps(body).encode())


def run(fn, fake):
    am.urllib.request.urlopen = fake
    return fn()


def test_parsers():
    assert am.best_date(REC) == ('1968-11-22', 'release')
    assert am.best_date({'first-release-date': '1960'}) == ('1960', 'recording')
    assert am.release_country(REC) == 'GB'           # XW is not a country
    assert am.release_country(NODATE) == 'US'
    assert am.tag_names(REC)[:2] == ['psychedelic', 'rock']
    assert am.clean_title('Dear Prudence (Official Video) [dQw4w9WgXcQ]') == 'Dear Prudence'
    assert am.title_candidates('Tipper', 'Tipper - Furlong') == ['Tipper - Furlong', 'Furlong']
    assert am.pick_recording([dict(REC, score=50)], 'The Beatles') is None
    assert am.pick_recording([REC], 'Someone Else') is None
    assert am.pick_artist([{'score': 92, 'name': 'Other Guy'}], 'Tipper') is None


def test_lookup_fills_and_keeps():
    artists = {}
    fake = FakeMB()
    e = run(lambda: am.lookup('The Beatles', 'Dear Prudence', {}, artists), fake)
    assert e['release_date'] == '1968-11-22' and e['v'] == cache_utils.METADATA_VERSION
    assert artists['The Beatles']['country'] == 'GB' and artists['The Beatles']['influences'] == ['Bob Dylan']
    assert e['genres'][0] == 'psychedelic'
    # an existing value is never overwritten
    e2 = run(lambda: am.lookup('The Beatles', 'Dear Prudence', {'release_date': '1970', 'genres': ['pop']}, {}), FakeMB())
    assert e2['release_date'] == '1970' and e2['genres'] == ['pop']


def test_country_fallbacks():
    artists = {}
    run(lambda: am.lookup('Tipper', 'Furlong', {}, artists), FakeMB())
    assert artists['Tipper']['country'] == 'GB' and artists['Tipper']['country_source'] == 'area'
    # no artist match at all: fall back to where the recording was released
    arts = {}
    nomatch = dict(NODATE, **{'artist-credit': [{'name': 'Nobody'}]})
    am.recording_info = lambda a, t: {'matched_title': 'x', 'release_date': None, 'date_source': None, 'release_country': 'US', 'genres': []}
    try:
        run(lambda: am.lookup('Nobody', 'x', {}, arts), FakeMB())
    finally:
        del am.recording_info
        import importlib; importlib.reload(am); am.time.sleep = lambda s: None; am.PAUSE = 0
    assert arts['Nobody']['country'] == 'US' and arts['Nobody']['country_source'] == 'release'


def test_old_artist_entry_refreshed_but_kept():
    artists = {'The Beatles': {'country': 'XX', 'influences': [], 'mbid': 'a1'}}      # version-1 entry
    art = run(lambda: am.artist_info('The Beatles', artists), FakeMB())
    assert art['country'] == 'XX' and art['influences'] == ['Bob Dylan'] and art['v'] == 2


def test_current_artist_entry_not_requested_again():
    fake = FakeMB()
    am.artist_info('X', {'X': {'v': 2, 'country': None}})
    run(lambda: am.artist_info('X', {'X': {'v': 2, 'country': None}}), fake)
    assert fake.calls == []


def test_throttle_stops_without_error_record():
    try:
        run(lambda: am.get('recording', {}), FakeMB(fail=503))
        assert False
    except am.Throttled:
        pass


def test_validator_wants_current_version():
    assert not cache_utils.ok_metadata({'release_date': '1968'})            # old entry: look up again once
    assert cache_utils.ok_metadata({'v': 2, 'release_date': '1968'})
    assert not cache_utils.ok_metadata({'v': 2, 'error': 'x', 'release_date': '1968'})


def test_main_dry_run_and_rerun():
    with tempfile.TemporaryDirectory() as d:
        csvp = os.path.join(d, 'list.csv')
        with open(csvp, 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f)
            w.writerow(['#', 'File', 'Track', 'Artist', 'Subgenre'])
            w.writerow([1, 'a.mp3', 'Dear Prudence', 'The Beatles', 'Rock'])
            w.writerow([2, 'b.mp3', 'Unknown thing', 'Nobody', 'Unclassified'])
        out = os.path.join(d, 'out.json')
        am.CSV_PATH, am.OUT_PATH = csvp, out
        cache_utils.ATTEMPTS_PATH = os.path.join(d, 'attempts.json')
        fake = FakeMB()
        am.urllib.request.urlopen = fake
        assert am.main(['--dry-run']) == 0
        assert not os.path.exists(out)                                      # nothing saved
        n = len(fake.calls)
        assert am.main([]) == 0
        data = json.load(open(out, encoding='utf-8'))
        assert data['tracks']['a.mp3']['release_date'] == '1968-11-22' and 'b.mp3' not in data['tracks']
        calls_after_first = len(fake.calls)
        assert am.main([]) == 0
        assert len(fake.calls) == calls_after_first                         # complete: no more requests
        # 503 on a fresh run: stops, exit code 1, nothing marked as failed
        os.remove(out)
        am.urllib.request.urlopen = FakeMB(fail=503)
        assert am.main([]) == 1
        assert not json.load(open(out, encoding='utf-8'))['tracks']


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name)
