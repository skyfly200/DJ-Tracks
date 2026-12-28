"""Checks that dashboard_server.py only takes requests from its own pages and only serves the library and app folders.
Runs a real server on a spare port against a temporary library; no packages beyond the standard library.

    python -X utf8 code/tests/test_server_security.py
"""
import http.client, os, sys, tempfile, threading
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'app'))
import dashboard_server as ds
import recordings

TMP = tempfile.mkdtemp()
ds.LIB = os.path.join(TMP, 'DJ Tracks')
ds.RECORDINGS = recordings.Recordings(os.path.join(ds.LIB, 'recording_settings.json'), os.path.join(TMP, 'Recordings'))


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


write(os.path.join(ds.LIB, 'song.mp3'), 'audio')
write(os.path.join(TMP, 'DJ Tracks old', 'private.txt'), 'secret')

WEB = ThreadingHTTPServer(('127.0.0.1', 0), ds.Handler)
threading.Thread(target=WEB.serve_forever, daemon=True).start()
PORT = WEB.server_address[1]
OWN = f'http://127.0.0.1:{PORT}'
EVIL = 'https://evil.example'


def call(method, path, headers=None, body=None):
    c = http.client.HTTPConnection('127.0.0.1', PORT, timeout=5)
    c.request(method, path, body=body, headers=headers or {})
    r = c.getresponse()
    data = r.read()
    c.close()
    return r.status, data


def recording_dir_setting():
    return ds.RECORDINGS.folder()


def test_sibling_folder_is_not_served():
    for path in ('/%2e%2e/DJ%20Tracks%20old/private.txt', '/../DJ%20Tracks%20old/private.txt'):
        status, data = call('GET', path)
        assert status == 404 and b'secret' not in data, (path, status, data)
    assert call('GET', '/song.mp3') == (200, b'audio')
    assert call('GET', '/dj_desk.html')[0] == 200


def test_post_from_another_site_changes_nothing():
    want = os.path.join(TMP, 'elsewhere')
    q = '/api/record-settings?dir=' + want.replace('\\', '/')
    for headers in ({'Origin': EVIL}, {'Origin': 'null'}, {'Origin': f'http://127.0.0.1:{PORT + 1}'},
                    {'Sec-Fetch-Site': 'cross-site'}, {'Origin': OWN, 'Sec-Fetch-Site': 'same-site'},
                    {'Origin': EVIL, 'Content-Type': 'application/x-www-form-urlencoded'}):
        status, _ = call('POST', q, headers, body=b'a=1')
        assert status == 403, (headers, status)
    assert recording_dir_setting() != os.path.normpath(want)
    for path in ('/api/start?job=export', '/api/run-all', '/api/stream/start', '/api/cache/clear?name=music_data.js'):
        assert call('POST', path, {'Origin': EVIL}, body=b'{}')[0] == 403, path


def test_own_pages_and_local_tools_still_work():
    for headers in ({'Origin': OWN, 'Sec-Fetch-Site': 'same-origin'},
                    {'Origin': f'http://localhost:{PORT}', 'Host': f'localhost:{PORT}'},
                    {}):
        status, data = call('POST', '/api/record-settings?dir=', headers)
        assert status == 200, (headers, status, data)
    assert call('GET', '/api/jobs', {'Sec-Fetch-Site': 'same-origin'})[0] == 200


def test_other_sites_cannot_load_or_frame_files():
    load = {'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script'}
    frame = {'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe'}
    link = {'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document'}
    for method in ('GET', 'HEAD'):
        assert call(method, '/song.mp3', load)[0] == 403
        assert call(method, '/dj_desk.html', frame)[0] == 403
        assert call(method, '/song.mp3', link)[0] == 200


def test_rebound_host_name_is_refused():
    for method, path in (('GET', '/api/jobs'), ('GET', '/song.mp3'), ('POST', '/api/record-settings?dir=')):
        assert call(method, path, {'Host': f'evil.example:{PORT}'})[0] == 403, (method, path)


if __name__ == '__main__':
    tests = [v for k, v in list(globals().items()) if k.startswith('test_')]
    for t in tests:
        t()
        print('ok', t.__name__)
    print(len(tests), 'passed')
    WEB.shutdown()
