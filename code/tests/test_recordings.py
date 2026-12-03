"""Checks for recordings.py (show recording files). No extra packages needed.

Run:  python code/tests/test_recordings.py   (or  python -m pytest code/tests)
"""
import json, os, sys, tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'app'))
import recordings


def make(tmp):
    return recordings.Recordings(os.path.join(tmp, 'settings.json'), os.path.join(tmp, 'Recordings'))


def test_safe_name_keeps_only_a_plain_webm_name():
    assert recordings.safe_name('show-2026-12-03_21-05-09.webm') == 'show-2026-12-03_21-05-09.webm'
    assert recordings.safe_name('../../etc/passwd') == 'passwd.webm'
    assert recordings.safe_name('a\\b\\c.webm') == 'a_b_c.webm'
    assert recordings.safe_name('') == 'show.webm'
    assert recordings.safe_name('x.exe') == 'x.exe.webm'


def test_chunks_are_appended_and_stop_reports_the_file():
    with tempfile.TemporaryDirectory() as tmp:
        r = make(tmp)
        code, info = r.start('show-a.webm')
        assert code == 200 and info['path'] == os.path.join(tmp, 'Recordings', 'show-a.webm')
        assert r.chunk(info['id'], b'abc')[0] == 200
        assert r.chunk(info['id'], b'def')[1]['bytes'] == 6
        # readable before stop: a crash here would still leave everything sent so far
        assert open(info['path'], 'rb').read() == b'abcdef'
        code, done = r.stop(info['id'])
        assert code == 200 and done == {'path': info['path'], 'bytes': 6}
        assert r.chunk(info['id'], b'x')[0] == 404
        assert r.stop(info['id'])[0] == 404


def test_same_name_never_overwrites():
    with tempfile.TemporaryDirectory() as tmp:
        r = make(tmp)
        a = r.start('show.webm')[1]
        b = r.start('show.webm')[1]
        assert a['name'] == 'show.webm' and b['name'] == 'show-2.webm'
        r.chunk(a['id'], b'1'); r.chunk(b['id'], b'2')
        r.stop(a['id']); r.stop(b['id'])
        assert open(a['path'], 'rb').read() == b'1' and open(b['path'], 'rb').read() == b'2'


def test_folder_setting():
    with tempfile.TemporaryDirectory() as tmp:
        r = make(tmp)
        assert r.settings()['dir'] == r.default_dir
        assert r.set_folder('relative/path')[0] == 400
        target = os.path.join(tmp, 'gigs', '2026')
        code, s = r.set_folder(target)
        assert code == 200 and s['dir'] == os.path.normpath(target) and os.path.isdir(target)
        assert r.start('x.webm')[1]['path'].startswith(os.path.normpath(target))
        assert json.load(open(r.settings_file))['dir'] == os.path.normpath(target)
        assert r.set_folder('')[1]['dir'] == r.default_dir


def test_unwritable_folder_is_refused():
    with tempfile.TemporaryDirectory() as tmp:
        r = make(tmp)
        blocker = os.path.join(tmp, 'file')
        open(blocker, 'w').close()
        assert r.set_folder(os.path.join(blocker, 'sub'))[0] == 400
        assert r.settings()['dir'] == r.default_dir


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name)
