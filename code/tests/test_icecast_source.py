"""Checks for icecast_source.py and the /api/stream endpoints against a fake Icecast server on localhost (no real Icecast needed).

Run:  python code/tests/test_icecast_source.py   (or  python -m pytest code/tests/test_icecast_source.py)
"""
import base64, http.client, json, os, socket, sys, threading, time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'app'))
import icecast_source as ic

PASSWORD = 'hunter2-secret'
FAST = dict(backoff=(0.05, 0.05), max_attempts=4)


class FakeIcecast:
    """Accepts source connections, checks the password, records the request and the audio bytes."""

    def __init__(self, password=PASSWORD, status=b'HTTP/1.1 100 Continue\r\n\r\n', drop_after=None):
        self.password, self.status, self.drop_after = password, status, drop_after
        self.conns, self.lock = [], threading.Lock()
        self.srv = socket.socket(); self.srv.bind(('127.0.0.1', 0)); self.srv.listen(5)
        self.port = self.srv.getsockname()[1]
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try: c, _ = self.srv.accept()
            except OSError: return
            threading.Thread(target=self._serve, args=(c,), daemon=True).start()

    def _serve(self, c):
        rec = {'head': b'', 'data': b''}
        buf = b''
        while b'\r\n\r\n' not in buf:
            part = c.recv(1024)
            if not part: return
            buf += part
        head, _, rest = buf.partition(b'\r\n\r\n')
        rec['head'] = head
        with self.lock: self.conns.append(rec)
        want = 'Basic ' + base64.b64encode(('source:' + self.password).encode()).decode()
        if want.encode() not in head:
            c.sendall(b'HTTP/1.1 401 Unauthorized\r\n\r\n'); c.close(); return
        c.sendall(self.status)
        if not self.status.startswith(b'HTTP/1.1 100') and not self.status.startswith(b'HTTP/1.1 200'):
            c.close(); return
        rec['data'] = rest
        c.settimeout(0.2)
        while True:
            try:
                part = c.recv(65536)
            except socket.timeout:
                continue
            except OSError:
                return
            if not part: return
            rec['data'] += part
            if self.drop_after and len(rec['data']) >= self.drop_after and len(self.conns) == 1:
                c.close(); return

    def close(self):
        self.srv.close()


def cfg(port_, **kw):
    d = {"host": "127.0.0.1", "port": port_, 'mount': '/mix.webm', 'password': PASSWORD, 'bitrate': 128, 'contentType': 'audio/webm;codecs=opus'}
    d.update(kw); return d


def wait(cond, secs=5):
    end = time.time() + secs
    while time.time() < end:
        if cond(): return True
        time.sleep(0.02)
    return False


def feed(src, n=1):
    """Pushes a header chunk and then audio, the way the browser does after a restart."""
    src.push(b'HEAD', True)
    for i in range(n): src.push(b'audio%d' % i, False)


def test_config_validation():
    bad = [dict(host=''), dict(host='a b'), dict(port=0), dict(port=99999), dict(port='x'), dict(mount=''), dict(mount='/a b'),
           dict(password=''), dict(password='x\r\nHost: evil'), dict(bitrate=5), dict(bitrate=999), dict(contentType='video/mp4')]
    for b in bad:
        try: ic.clean_config(cfg(8000, **b))
        except ic.ConfigError: continue
        raise AssertionError('accepted ' + repr(b))
    ok = ic.clean_config(cfg(8000, mount='mix.webm'))
    assert ok['mount'] == '/mix.webm' and ok['contentType'] == 'audio/webm'


def test_streams_audio_with_icecast_request():
    s = FakeIcecast()
    src = ic.IcecastSource(cfg(s.port), **FAST); src.start()
    try:
        assert wait(lambda: src.state == 'live'), src.status()
        assert src.restart == 1
        feed(src, 3)
        assert wait(lambda: s.conns and s.conns[0]['data'].startswith(b'HEADaudio0audio1audio2')), s.conns
        head = s.conns[0]['head'].decode()
        assert head.startswith('PUT /mix.webm HTTP/1.1')
        assert 'Content-Type: audio/webm' in head and 'Ice-Bitrate: 128' in head
    finally:
        src.stop(); s.close()
    assert src.state == 'stopped'


def test_data_before_header_is_ignored():
    s = FakeIcecast()
    src = ic.IcecastSource(cfg(s.port), **FAST); src.start()
    try:
        assert wait(lambda: src.state == 'live')
        src.push(b'mid-stream', False)          # cannot start an Icecast connection
        feed(src, 1)
        assert wait(lambda: s.conns[0]['data'] == b'HEADaudio0'), s.conns[0]['data']
    finally:
        src.stop(); s.close()


def test_wrong_password_is_fatal_and_not_leaked():
    s = FakeIcecast(password='something-else')
    src = ic.IcecastSource(cfg(s.port), **FAST); src.start()
    try:
        assert wait(lambda: src.state == 'error')
        assert len(s.conns) == 1                # no retries
        blob = json.dumps(src.status())
        assert PASSWORD not in blob and 'password' in src.message.lower()
    finally:
        src.stop(); s.close()


def test_mount_in_use_retries_then_gives_up():
    s = FakeIcecast(status=b'HTTP/1.1 403 Forbidden\r\n\r\n')
    src = ic.IcecastSource(cfg(s.port), **FAST); src.start()
    try:
        assert wait(lambda: src.state == 'error')
        assert len(s.conns) == 4 and 'Gave up' in src.message
        assert PASSWORD not in json.dumps(src.status())
    finally:
        src.stop(); s.close()


def test_unreachable_server_backs_off_and_recovers():
    probe = socket.socket(); probe.bind(('127.0.0.1', 0)); port = probe.getsockname()[1]; probe.close()
    src = ic.IcecastSource(cfg(port), backoff=(0.05,), max_attempts=50); src.start()
    try:
        assert wait(lambda: src.state == 'reconnecting' and src.attempt >= 2)
        srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try: srv.bind(('127.0.0.1', port))
        except OSError: srv.close(); return     # port taken by something else meanwhile; nothing to prove
        srv.close()
        s = FakeIcecast.__new__(FakeIcecast)
        s.password, s.status, s.drop_after, s.conns, s.lock = PASSWORD, b'HTTP/1.1 100 Continue\r\n\r\n', None, [], threading.Lock()
        s.srv = socket.socket(); s.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.srv.bind(('127.0.0.1', port)); s.srv.listen(5); s.port = port
        threading.Thread(target=s._accept, daemon=True).start()
        assert wait(lambda: src.state == 'live'), src.status()
        assert src.attempt == 0
        s.close()
    finally:
        src.stop()


def test_reconnects_after_drop_and_asks_for_a_new_header():
    s = FakeIcecast(drop_after=10)
    src = ic.IcecastSource(cfg(s.port), **FAST); src.start()
    try:
        assert wait(lambda: src.state == 'live')
        feed(src, 3)
        assert wait(lambda: src.restart >= 2 and src.state == 'live', 8), src.status()
        assert len(s.conns) >= 2
        src.push(b'late', False)                # stale mid-stream audio is refused after the reconnect
        feed(src, 1)
        assert wait(lambda: s.conns[-1]['data'] == b'HEADaudio0'), s.conns[-1]['data']
    finally:
        src.stop(); s.close()


def test_queue_drops_oldest_when_the_server_is_slow():
    src = ic.IcecastSource(cfg(1), **FAST)      # never started: nothing drains
    src.push(b'H', True)
    for i in range(ic.QUEUE_CHUNKS + 20): src.push(b'x%d' % i, False)
    assert src._q.qsize() == ic.QUEUE_CHUNKS


def test_dashboard_endpoints():
    import dashboard_server as ds
    from http.server import ThreadingHTTPServer
    web = ThreadingHTTPServer(('127.0.0.1', 0), ds.Handler)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    s = FakeIcecast()
    def call(method, path, body=None):
        c = http.client.HTTPConnection('127.0.0.1', web.server_address[1], timeout=5)
        c.request(method, path, body=body); r = c.getresponse(); out = json.loads(r.read()); c.close(); return r.status, out
    try:
        assert call('GET', '/api/stream')[1]['state'] == 'idle'
        assert call('POST', '/api/stream/data?header=1', b'x')[0] == 409
        code, out = call('POST', '/api/stream/start', json.dumps(cfg(s.port, password='')).encode())
        assert code == 400 and PASSWORD not in json.dumps(out)
        code, out = call('POST', '/api/stream/start', json.dumps(cfg(s.port)).encode())
        assert code == 200 and 'password' not in out
        assert wait(lambda: call('GET', '/api/stream')[1]['state'] == 'live')
        call('POST', '/api/stream/data?header=1', b'HEAD'); call('POST', '/api/stream/data?header=0', b'more')
        assert wait(lambda: s.conns and s.conns[0]['data'] == b'HEADmore')
        st = call('GET', '/api/stream')[1]
        assert st['bytes'] >= 8 and PASSWORD not in json.dumps(st)
        assert call('POST', '/api/stream/stop')[1]['state'] in ('idle', 'stopped')
        assert call('GET', '/api/stream')[1]['state'] == 'idle'
    finally:
        ds.stream_stop(); web.shutdown(); s.close()


if __name__ == '__main__':
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith('test_') and callable(fn):
            fn(); n += 1; print('ok', name)
    print(n, 'passed')
