"""Checks for analyze_art.py against fake cover services (no network) and throwaway audio files.

Run:  python code/tests/test_analyze_art.py   (or  python -m pytest code/tests/test_analyze_art.py)
"""
import json, os, shutil, struct, subprocess, sys, tempfile, urllib.error, zlib

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'app'))
import analyze_art as aa
import analyze_lyrics as al

aa.time.sleep = lambda s: None
al.time.sleep = lambda s: None
aa.PAUSE = {}


def png(w, h, shade=0):
    raw = b''.join(b'\x00' + bytes([shade, 80, 160]) * w for _ in range(h))
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')


COVER = png(300, 300, 10)
OTHER = png(400, 400, 99)         # a different real cover
VIDEO = png(640, 360, 50)         # a YouTube frame
TINY = png(64, 64)

SONGS = {('tipper', 'furlong'): COVER, ('daft punk', 'one more time'): OTHER}


class Fake:
    """Deezer knows SONGS; its images are fetched from fake://<n>. `status` makes Deezer answer an HTTP error."""

    def __init__(self, status=None, songs=SONGS):
        self.calls, self.status, self.songs = [], status, songs
        self.images = {}

    def __call__(self, url, service, accept='application/json'):
        self.calls.append(url)
        if self.status:
            raise aa.RateLimited(f'{service} {self.status}')
        if url.startswith('fake://'):
            return self.images[url]
        if 'api.deezer.com' in url:
            q = aa.urllib.parse.parse_qs(aa.urllib.parse.urlparse(url).query)['q'][0].lower()
            data = []
            for (a, t), img in self.songs.items():
                if a in q and t in q:
                    u = f'fake://{a}/{t}'
                    self.images[u] = img
                    data.append({'title': t.title(), 'artist': {'name': a.title()}, 'album': {'title': 'Album', 'cover_xl': u}})
            # a different artist's song with the same title must never be taken
            data.append({'title': 'Furlong', 'artist': {'name': 'Someone Else'}, 'album': {'title': 'Nope', 'cover_xl': 'fake://nope'}})
            self.images['fake://nope'] = png(500, 500, 200)
            return json.dumps({'data': data}).encode()
        return json.dumps({'results': [], 'recordings': []}).encode()


def setup(files):
    d = tempfile.mkdtemp()
    aa.MUSIC_DIR = d
    aa.CSV_PATH = os.path.join(d, 'subgenre_sample.csv')
    aa.OUT_PATH = os.path.join(d, 'analysis_art.json')
    aa.SETTINGS_PATH = os.path.join(d, 'art_settings.json')
    import cache_utils
    cache_utils.MUSIC_DIR = d
    cache_utils.ATTEMPTS_PATH = os.path.join(d, 'analysis_attempts.json')
    lines = ['#,File,Artist,Track,Tagged genre,Subgenre,Confidence']
    for i, (name, artist, title, pic) in enumerate(files, 1):
        with open(os.path.join(d, name), 'wb') as f:
            f.write(b'\xff\xfb\x90\x00' + b'\x00' * 417 * 40)
        if pic:
            aa._write_picture(os.path.join(d, name), pic, 'image/png')
        lines.append(f'{i},{name},{artist},{title},,x,High')
    with open(aa.CSV_PATH, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    return d


def run(args=(), fake=None):
    fake = fake or Fake()
    aa.http_get = fake
    code = aa.main(list(args))
    return code, fake


def result():
    return json.load(open(aa.OUT_PATH, encoding='utf-8'))


def test_embeds_missing_cover_and_leaves_tags():
    d = setup([('a.mp3', 'Tipper', 'Furlong', None)])
    from mutagen.id3 import ID3, TIT2
    t = ID3(); t.add(TIT2(encoding=3, text=['Furlong'])); t.save(os.path.join(d, 'a.mp3'))
    mtime = os.path.getmtime(os.path.join(d, 'a.mp3'))
    run()
    assert aa.picture_of(os.path.join(d, 'a.mp3')) == COVER
    assert str(ID3(os.path.join(d, 'a.mp3'))['TIT2']) == 'Furlong'          # other tags kept
    assert int(os.path.getmtime(os.path.join(d, 'a.mp3'))) == int(mtime)
    e = result()['a.mp3']
    assert e['art'] == 'cover' and e['source'] == 'deezer' and os.path.exists(os.path.join(d, e['thumb']))
    assert not [f for f in os.listdir(d) if f.endswith('.tmp.mp3') or '.art.tmp' in f]
    shutil.rmtree(d)


def test_never_overwrites_existing_cover_and_rerun_is_quiet():
    d = setup([('a.mp3', 'Tipper', 'Furlong', OTHER)])
    _, fake = run()
    assert aa.picture_of(os.path.join(d, 'a.mp3')) == OTHER
    assert not fake.calls and result()['a.mp3']['art'] == 'cover'
    _, fake = run(['--refresh'])
    assert not fake.calls and aa.picture_of(os.path.join(d, 'a.mp3')) == OTHER
    shutil.rmtree(d)


def test_video_thumbnail_kept_unless_asked_then_backed_up_and_restorable():
    d = setup([('a.mp3', 'Tipper', 'Furlong', VIDEO)])
    _, fake = run()
    assert aa.picture_of(os.path.join(d, 'a.mp3')) == VIDEO and not fake.calls
    assert result()['a.mp3']['art'] == 'thumbnail'
    run(['--replace-thumbnails'])
    assert aa.picture_of(os.path.join(d, 'a.mp3')) == COVER
    e = result()['a.mp3']
    assert e['replaced'] == 'thumbnail' and open(os.path.join(d, e['backup']), 'rb').read() == VIDEO
    run(['--restore'])
    assert aa.picture_of(os.path.join(d, 'a.mp3')) == VIDEO
    shutil.rmtree(d)


def test_settings_file_turns_on_thumbnail_replacement():
    d = setup([('a.mp3', 'Tipper', 'Furlong', VIDEO)])
    aa.save_settings({'replaceThumbnails': True})
    run()
    assert aa.picture_of(os.path.join(d, 'a.mp3')) == COVER
    shutil.rmtree(d)


def test_wrong_artist_not_taken_and_not_found_counts_tries():
    d = setup([('a.mp3', 'Nobody', 'Furlong', None)])
    for n in (1, 2, 3):
        run()
        assert aa.picture_of(os.path.join(d, 'a.mp3')) is None
    assert json.load(open(os.path.join(d, 'analysis_attempts.json')))['analysis_art.json']['a.mp3'] == 3
    _, fake = run()                                    # gave up: no more lookups until --refresh
    assert not fake.calls
    shutil.rmtree(d)


def test_video_thumbnail_not_found_keeps_it_and_does_not_retry():
    d = setup([('a.mp3', 'Nobody', 'Furlong', VIDEO)])
    run(['--replace-thumbnails'])
    assert aa.picture_of(os.path.join(d, 'a.mp3')) == VIDEO
    _, fake = run(['--replace-thumbnails'])
    assert not fake.calls
    shutil.rmtree(d)


def test_throttling_stops_without_recording_a_miss():
    d = setup([('a.mp3', 'Tipper', 'Furlong', None)])
    code, _ = run(fake=Fake(status=429))
    assert code == 2
    assert 'analysis_attempts.json' not in os.listdir(d) or not json.load(open(os.path.join(d, 'analysis_attempts.json'))).get('analysis_art.json')
    assert result()['a.mp3']['art'] == 'none' and result()['a.mp3'].get('v') is None   # scanned, not marked as a miss
    code, _ = run()
    assert code == 0 and aa.picture_of(os.path.join(d, 'a.mp3')) == COVER
    shutil.rmtree(d)


def test_dry_run_and_tiny_covers():
    d = setup([('a.mp3', 'Tipper', 'Furlong', None)])
    run(['--dry-run'])
    assert aa.picture_of(os.path.join(d, 'a.mp3')) is None
    run(fake=Fake(songs={('tipper', 'furlong'): TINY}))
    assert aa.picture_of(os.path.join(d, 'a.mp3')) is None          # too small to embed
    shutil.rmtree(d)


def test_messy_tags_use_the_title_split():
    d = setup([('b.mp3', 'Tippermusic', 'Tipper - Furlong', None)])
    run()
    assert aa.picture_of(os.path.join(d, 'b.mp3')) == COVER
    shutil.rmtree(d)


def test_failed_write_leaves_file_untouched():
    d = setup([('a.mp3', 'Tipper', 'Furlong', OTHER)])
    p = os.path.join(d, 'a.mp3')
    before = open(p, 'rb').read()
    orig = aa._write_picture
    aa._write_picture = lambda *a: (_ for _ in ()).throw(IOError('disk full'))
    try:
        aa.embed(p, COVER)
    except IOError:
        pass
    finally:
        aa._write_picture = orig
    assert open(p, 'rb').read() == before and not [f for f in os.listdir(d) if 'tmp' in f]
    shutil.rmtree(d)


def _ffmpeg_file(d, name, extra):
    out = os.path.join(d, name)
    subprocess.run(['ffmpeg', '-v', 'quiet', '-f', 'lavfi', '-i', 'sine=d=1'] + extra + [out], check=True)
    return out


def test_other_formats_roundtrip():
    if not shutil.which('ffmpeg'):
        print('  (skipped: no ffmpeg)')
        return
    d = tempfile.mkdtemp()
    for name, extra in [('t.flac', []), ('t.m4a', ['-c:a', 'aac']), ('t.ogg', ['-c:a', 'libvorbis'])]:
        p = _ffmpeg_file(d, name, extra)
        assert aa.picture_of(p) is None
        aa.embed(p, COVER)
        assert aa.picture_of(p) == COVER, name
        aa.embed(p, OTHER)                                           # replacing leaves one picture, not two
        assert aa.picture_of(p) == OTHER, name
    shutil.rmtree(d)


def test_image_info_and_kinds():
    assert aa.image_info(COVER)[1:] == (300, 300) and aa.kind_of(COVER) == 'cover'
    assert aa.kind_of(VIDEO) == 'thumbnail' and aa.kind_of(b'garbage') == 'cover'
    assert aa.good_cover(COVER) and not aa.good_cover(VIDEO) and not aa.good_cover(TINY)


def test_validator():
    import cache_utils as cu
    assert cu.ok_art({'art': 'cover'}) and cu.ok_art({'art': 'thumbnail'})
    assert not cu.ok_art({'art': 'none'}) and not cu.ok_art({'error': 'x'})


if __name__ == '__main__':
    fails = 0
    tests = [(k, v) for k, v in sorted(globals().items()) if k.startswith('test_')]
    for name, fn in tests:
        try:
            fn()
            print('ok  ', name)
        except Exception as e:
            import traceback; traceback.print_exc()
            fails += 1
            print('FAIL', name, e)
    print(f'{len(tests) - fails}/{len(tests)} pass')
    sys.exit(1 if fails else 0)
