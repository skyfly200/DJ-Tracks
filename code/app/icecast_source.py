"""Icecast source client: pushes the encoded mains mix from the DJ Desk to an Icecast server.

The browser encodes the mix (MediaRecorder, Opus in WebM) and posts the chunks to dashboard_server.py, which hands them to an
IcecastSource. The source keeps one connection to the Icecast source port (HTTP PUT with Basic auth), reconnects after a drop with a
bounded backoff, and never exposes or logs the source password.

The connection and request code is kept apart from the encoder on purpose: a Shoutcast source (ICY handshake) can be added as another
subclass of Transport-level code without touching the encoder or the dashboard endpoints.
"""
import base64, queue, re, socket, ssl, threading, time

CONTENT_TYPES = ('audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/aac')
BACKOFF = (1, 2, 4, 8, 15, 30)        # seconds between reconnect attempts; the last value repeats
MAX_ATTEMPTS = 12                      # consecutive failed connects before giving up
QUEUE_CHUNKS = 120                     # about a minute at 2 chunks a second; older audio is dropped to stay live
SOCKET_TIMEOUT = 8
MAX_CHUNK = 4 * 1024 * 1024

HOST_RE = re.compile(r'^[A-Za-z0-9._\-\[\]:]{1,253}$')
MOUNT_RE = re.compile(r'^/[A-Za-z0-9._\-/]{1,100}$')


class ConfigError(ValueError):
    pass


def clean_config(raw):
    """Validates the settings from the browser. Raises ConfigError with a message that is safe to show."""
    raw = raw or {}
    host = str(raw.get('host', '')).strip()
    if not host or not HOST_RE.match(host):
        raise ConfigError('Enter the server host name or IP address.')
    try:
        port = int(raw['port']) if raw.get('port') not in (None, '') else 8000
    except (TypeError, ValueError):
        raise ConfigError('The port must be a number.')
    if not 1 <= port <= 65535:
        raise ConfigError('The port must be between 1 and 65535.')
    mount = str(raw.get('mount', '')).strip()
    if mount and not mount.startswith('/'):
        mount = '/' + mount
    if not MOUNT_RE.match(mount):
        raise ConfigError('Enter the mount point, for example /mix.webm.')
    password = str(raw.get('password', ''))
    if not password or '\r' in password or '\n' in password:
        raise ConfigError('Enter the source password.')
    try:
        bitrate = int(raw['bitrate']) if raw.get('bitrate') not in (None, '') else 128
    except (TypeError, ValueError):
        raise ConfigError('The bitrate must be a number of kbps.')
    if not 16 <= bitrate <= 320:
        raise ConfigError('The bitrate must be between 16 and 320 kbps.')
    ctype = str(raw.get('contentType') or 'audio/webm').split(';')[0].strip().lower()
    if ctype not in CONTENT_TYPES:
        raise ConfigError('Unsupported audio format ' + ctype + '.')
    name = re.sub(r'[\r\n]', ' ', str(raw.get('name') or 'DJ Desk mix'))[:100]
    return {'host': host, 'port': port, 'mount': mount, 'password': password, 'bitrate': bitrate,
            'contentType': ctype, 'name': name, 'tls': bool(raw.get('tls'))}


class IcecastSource:
    """One streaming session. start() launches the worker, push() feeds it, stop() ends it."""

    def __init__(self, config, backoff=BACKOFF, max_attempts=MAX_ATTEMPTS, clock=time.monotonic, sleep=None):
        self.cfg = clean_config(config)
        self.backoff, self.max_attempts = tuple(backoff), max_attempts
        self._stop = threading.Event()
        self._sleep = sleep or (lambda s: self._stop.wait(s))
        self._q = queue.Queue(QUEUE_CHUNKS)
        self._lock = threading.Lock()
        self._sock = None
        self._thread = None
        self._clock = clock
        self.state = 'idle'            # idle, connecting, live, reconnecting, error, stopped
        self.message = ''
        self.attempt = 0
        self.restart = 0               # bumps each time the encoder must start over (a new connection needs a fresh header)
        self.bytes_sent = 0
        self.since = None
        self._need_header = True

    # ---- public ----
    def start(self):
        self._thread = threading.Thread(target=self._run, name='icecast-source', daemon=True)
        self._set('connecting', 'Connecting to ' + self.cfg['host'] + ':' + str(self.cfg['port']) + self.cfg['mount'] + ' ...')
        self._thread.start()

    def stop(self):
        self._stop.set()
        self._close()
        if self._thread and self._thread is not threading.current_thread():
            self._thread.join(timeout=3)
        self._set('stopped', 'Stopped.')

    def push(self, data, header):
        """Queue one encoder chunk. header=True marks the first chunk of a fresh encoder run (it carries the container header)."""
        if self._stop.is_set() or self.state in ('error', 'stopped') or not data or len(data) > MAX_CHUNK:
            return
        with self._lock:
            if self._need_header:
                if not header:
                    return                     # mid-stream data cannot start a new Icecast connection
                self._need_header = False
        while True:
            try:
                self._q.put_nowait(data); return
            except queue.Full:
                try: self._q.get_nowait()      # stay live: drop the oldest audio
                except queue.Empty: pass

    def status(self):
        """Safe to send to the browser or log: it never holds the password."""
        return {'state': self.state, 'message': self.message, 'attempt': self.attempt, 'restart': self.restart,
                'bytes': self.bytes_sent, 'seconds': int(self._clock() - self.since) if self.since and self.state == 'live' else 0,
                'target': self.cfg['host'] + ':' + str(self.cfg['port']) + self.cfg['mount']}

    # ---- internals ----
    def _set(self, state, message=''):
        self.state, self.message = state, self._scrub(message)

    def _scrub(self, text):
        return str(text).replace(self.cfg['password'], '***') if self.cfg['password'] else str(text)

    def _close(self):
        with self._lock:
            s, self._sock = self._sock, None
        if s:
            try: s.close()
            except OSError: pass

    def _connect(self):
        cfg = self.cfg
        raw = socket.create_connection((cfg['host'], cfg['port']), timeout=SOCKET_TIMEOUT)
        sock = raw
        if cfg['tls']:
            sock = ssl.create_default_context().wrap_socket(raw, server_hostname=cfg['host'])
        sock.settimeout(SOCKET_TIMEOUT)
        auth = base64.b64encode(('source:' + cfg['password']).encode('utf-8')).decode('ascii')
        lines = ['PUT ' + cfg['mount'] + ' HTTP/1.1', 'Host: ' + cfg['host'] + ':' + str(cfg['port']),
                 'Authorization: Basic ' + auth, 'User-Agent: DJ-Desk/1.0', 'Content-Type: ' + cfg['contentType'],
                 'Ice-Name: ' + cfg['name'], 'Ice-Public: 0', 'Ice-Bitrate: ' + str(cfg['bitrate']),
                 'Ice-Audio-Info: bitrate=' + str(cfg['bitrate']), 'Expect: 100-continue']
        sock.sendall(('\r\n'.join(lines) + '\r\n\r\n').encode('ascii'))
        reply = b''
        while b'\r\n\r\n' not in reply and len(reply) < 8192:
            part = sock.recv(1024)
            if not part:
                raise ConnectionError('The server closed the connection.')
            reply += part
        m = re.match(rb'HTTP/\d\.\d (\d{3})', reply)
        code = int(m.group(1)) if m else 0
        if code in (100, 200):
            return sock
        sock.close()
        if code == 401:
            raise PermissionError('The server rejected the source password.')
        if code == 403:
            raise ConnectionError('The mount point is already in use or not allowed (403).')
        raise ConnectionError('The server answered ' + (str(code) if code else 'something unexpected') + '.')

    def _run(self):
        failures = 0
        while not self._stop.is_set():
            try:
                sock = self._connect()
            except PermissionError as e:
                self._set('error', str(e)); return          # a wrong password never fixes itself, so do not retry
            except (OSError, ConnectionError, ssl.SSLError) as e:
                failures += 1
                self.attempt = failures
                if failures >= self.max_attempts:
                    self._set('error', 'Gave up after ' + str(failures) + ' attempts: ' + type(e).__name__ + ' ' + str(e)); return
                delay = self.backoff[min(failures - 1, len(self.backoff) - 1)]
                self._set('reconnecting', 'Connection failed (' + str(e) + '). Retrying in ' + str(delay) + ' s.')
                self._sleep(delay)
                continue
            with self._lock:
                self._sock = sock
            failures = 0
            self.attempt = 0
            self.since = self._clock()
            # A new connection needs a fresh container header, so drop whatever is queued and ask the encoder to restart.
            self._drain()
            with self._lock:
                self._need_header = True
            self.restart += 1
            self._set('live', 'Streaming to ' + self.status()['target'])
            try:
                self._pump(sock)
            except (OSError, ssl.SSLError) as e:
                if self._stop.is_set():
                    return
                self._close()
                failures = 1
                self.attempt = failures
                self._set('reconnecting', 'Connection lost (' + type(e).__name__ + '). Reconnecting.')
                self._sleep(self.backoff[0])
        self._close()

    def _drain(self):
        while True:
            try: self._q.get_nowait()
            except queue.Empty: return

    def _pump(self, sock):
        while not self._stop.is_set():
            try:
                data = self._q.get(timeout=0.5)
            except queue.Empty:
                self._check_alive(sock)
                continue
            sock.sendall(data)
            self.bytes_sent += len(data)

    def _check_alive(self, sock):
        """Icecast closes the connection if it stops accepting us; notice it while no audio is flowing."""
        sock.setblocking(False)
        try:
            if sock.recv(1) == b'':
                raise ConnectionError('The server closed the connection.')
        except (BlockingIOError, ssl.SSLWantReadError):
            pass
        finally:
            try: sock.settimeout(SOCKET_TIMEOUT)
            except OSError: pass
