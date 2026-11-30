"""Local control server for the DJ Library dashboard.

Serves the library folder (plus the app files beside this script) on http://127.0.0.1:8765 and lets the dashboard start, stop and monitor jobs.
Only 127.0.0.1 is bound. Jobs are whitelisted below; the download command comes from jobs_config.json.

Usage:
    python dashboard_server.py          then open http://127.0.0.1:8765/music_dashboard.html
"""
import json, mimetypes, os, re, subprocess, sys, time
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote

CODE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.normpath(os.path.join(CODE, '..', '..', 'DJ Tracks'))  # music + generated data
PORT = 8765
CONFIG = os.path.join(LIB, 'jobs_config.json')
STATE = os.path.join(LIB, 'jobs_state.json')

# name -> (label, argv after python, one_shot)
JOBS = {
    'analyze_basic': ('Basic analysis (BPM, key, loudness)', ['analyze_tracks.py'], False),
    'analyze_advanced': ('Advanced analysis (tonal balance, structure)', ['analyze_advanced.py'], False),
    'analyze_instruments': ('Instrument tagging (YAMNet)', ['analyze_instruments.py'], False),
    'analyze_metadata': ('Metadata (MusicBrainz)', ['analyze_metadata.py'], False),
    'analyze_waveform': ('Waveform and spectrum', ['analyze_waveform.py'], False),
    'export': ('Rebuild dashboard data', ['export_music_data.py'], True),
    'tag_subgenres': ('Label and tag new files', ['tag_subgenres.py'], True),
}
PROGRESS = re.compile(r'\[(\d+)/(\d+)\]')


def load_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def save_state(state):
    with open(STATE, 'w', encoding='utf-8') as f:
        json.dump(state, f, indent=1)


def alive(pid):
    if not pid:
        return False
    out = subprocess.run(['tasklist', '/FI', f'PID eq {pid}', '/NH'], capture_output=True, text=True).stdout
    return str(pid) in out


def job_status(name, state):
    label, _, one_shot = JOBS[name]
    info = state.get(name, {})
    log_path = os.path.join(LIB, info.get('log') or f'{name}_server.log')
    log_lines = []
    if os.path.exists(log_path):
        with open(log_path, encoding='utf-8', errors='replace') as f:
            log_lines = f.read().splitlines()
    done = total = None
    last = ''
    for line in log_lines:
        m = PROGRESS.search(line)
        if m:
            done, total = int(m.group(1)), int(m.group(2))
        if line.strip():
            last = line.strip()
    running = alive(info.get('pid'))
    finished = (not running) and bool(info.get('pid'))
    return {
        'name': name, 'label': label, 'oneShot': one_shot, 'running': running,
        'status': 'running' if running else ('finished' if finished else 'idle'),
        'done': done, 'total': total, 'lastLine': last[-200:], 'startedAt': info.get('startedAt'),
    }


def start_job(name):
    if name not in JOBS and name != 'download':
        return 404, {'error': 'unknown job'}
    state = load_json(STATE, {})
    if alive(state.get(name, {}).get('pid')):
        return 409, {'error': 'already running'}
    if name == 'download':
        cfg = load_json(CONFIG, {})
        argv = cfg.get('download_command')
        if not argv:
            return 400, {'error': 'download not configured: set download_command in jobs_config.json'}
    else:
        argv = [sys.executable, '-u', '-X', 'utf8', os.path.join(CODE, JOBS[name][1][0])]
    log = open(os.path.join(LIB, f'{name}_server.log'), 'w', encoding='utf-8')
    proc = subprocess.Popen(argv, cwd=LIB, stdout=log, stderr=subprocess.STDOUT)
    state[name] = {'pid': proc.pid, 'startedAt': time.strftime('%Y-%m-%d %H:%M:%S')}
    save_state(state)
    return 200, {'started': name, 'pid': proc.pid}


def stop_job(name):
    state = load_json(STATE, {})
    pid = state.get(name, {}).get('pid')
    if not alive(pid):
        return 200, {'stopped': name, 'note': 'not running'}
    subprocess.run(['taskkill', '/PID', str(pid), '/T', '/F'], capture_output=True)
    return 200, {'stopped': name}


# cached analysis outputs the dashboard can list and clear (media is never touched)
CACHE_FILES = {
    'analysis.json': 'Basic analysis (BPM, key, loudness)',
    'analysis_advanced.json': 'Advanced analysis (tonal balance, structure)',
    'analysis_instruments.json': 'Instrument tags (YAMNet)',
    'analysis_metadata.json': 'Metadata (MusicBrainz)',
    'analysis_waveform.json': 'Waveform and spectrum',
    'analysis_beats.json': 'Beat grids',
    'similar_songs.json': 'Similar songs (Faiss)',
    'track_metadata.json': 'Structured tags (genre, moods, descriptors)',
    'llm_cache.json': 'LLM classification answers',
    'music_data.js': 'Dashboard data export',
}


def cache_list():
    out = []
    for name, label in CACHE_FILES.items():
        p = os.path.join(LIB, name)
        exists = os.path.exists(p)
        out.append({'name': name, 'label': label, 'exists': exists,
                    'size': os.path.getsize(p) if exists else 0,
                    'modified': time.strftime('%Y-%m-%d %H:%M', time.localtime(os.path.getmtime(p))) if exists else None})
    return out


def clear_cache(name):
    if name not in CACHE_FILES:
        return 404, {'error': 'not a cache file'}
    state = load_json(STATE, {})
    if any(alive(state.get(j, {}).get('pid')) for j in JOBS if j.startswith('analyze')):
        return 409, {'error': 'an analysis job is running; stop it before clearing'}
    p = os.path.join(LIB, name)
    if os.path.exists(p):
        os.remove(p)
        return 200, {'cleared': name}
    return 200, {'cleared': name, 'note': 'already empty'}


# ---- on-demand stem separation (Demucs, htdemucs model) ----
STEMS_DIR = os.path.join(LIB, 'stems')
STEM_NAMES = ['vocals', 'drums', 'bass', 'other']


def _stem_base(name):
    return os.path.splitext(os.path.basename(name))[0]


def stems_status(name):
    from urllib.parse import quote
    base = _stem_base(name)
    d = os.path.join(STEMS_DIR, 'htdemucs', base)
    if all(os.path.exists(os.path.join(d, s + '.wav')) for s in STEM_NAMES):
        return {'status': 'ready', 'stems': {s: f"/stems/htdemucs/{quote(base)}/{s}.wav" for s in STEM_NAMES}}
    state = load_json(STATE, {})
    pid = state.get('stems:' + name, {}).get('pid')
    if alive(pid):
        return {'status': 'running'}
    return {'status': 'none'}


def start_stems(name):
    if not os.path.isfile(os.path.join(LIB, name)):
        return 404, {'error': 'track not found'}
    st = stems_status(name)
    if st['status'] != 'none':
        return 200, st
    os.makedirs(os.path.join(STEMS_DIR, 'logs'), exist_ok=True)
    log = open(os.path.join(STEMS_DIR, 'logs', _stem_base(name) + '.log'), 'w', encoding='utf-8')
    proc = subprocess.Popen([sys.executable, '-m', 'demucs.separate', '-n', 'htdemucs', '-o', STEMS_DIR,
                             os.path.join(LIB, name)], cwd=LIB, stdout=log, stderr=subprocess.STDOUT)
    state = load_json(STATE, {})
    state['stems:' + name] = {'pid': proc.pid, 'startedAt': time.strftime('%Y-%m-%d %H:%M:%S')}
    save_state(state)
    return 200, {'status': 'running'}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=LIB, **kw)

    def send_json(self, code, obj):
        body = json.dumps(obj).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == '/api/stems':
            file = parse_qs(u.query).get('file', [''])[0]
            return self.send_json(200, stems_status(file))
        if u.path == '/api/cache':
            return self.send_json(200, {'caches': cache_list()})
        if u.path == '/api/jobs':
            state = load_json(STATE, {})
            names = list(JOBS.keys()) + ['download']
            jobs = [job_status(n, state) for n in JOBS]
            cfg = load_json(CONFIG, {})
            jobs.append({'name': 'download', 'label': cfg.get('download_label', 'Download new music'),
                         'oneShot': True, 'running': alive(state.get('download', {}).get('pid')),
                         'status': 'not configured' if not cfg.get('download_command') else 'configured',
                         'done': None, 'total': None, 'lastLine': '', 'startedAt': None})
            return self.send_json(200, {'jobs': jobs, 'time': time.strftime('%H:%M:%S')})
        if u.path.startswith('/api/'):
            return self.send_json(404, {'error': 'no such endpoint'})
        return self.serve_file(u.path)

    def serve_file(self, url_path):
        """Serve a library file with HTTP Range support so the browser can seek in audio."""
        rel = unquote(url_path).lstrip('/')
        full = os.path.normpath(os.path.join(LIB, rel))
        if not os.path.isfile(full):  # html/css/js live next to this script, not in the music folder
            full = os.path.normpath(os.path.join(CODE, rel))
        if not (full.startswith(LIB) or full.startswith(CODE)) or not os.path.isfile(full):
            return super().do_GET()
        size = os.path.getsize(full)
        ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
        start, end, code = 0, size - 1, 200
        rng = self.headers.get('Range')
        if rng:
            m = re.match(r'bytes=(\d*)-(\d*)', rng)
            if m:
                s_, e_ = m.group(1), m.group(2)
                if s_ == '' and e_:
                    start = max(0, size - int(e_))
                else:
                    start = int(s_) if s_ else 0
                    end = min(int(e_), size - 1) if e_ else size - 1
                if start > end or start >= size:
                    self.send_response(416)
                    self.send_header('Content-Range', f'bytes */{size}')
                    self.end_headers()
                    return
                code = 206
        length = end - start + 1
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Length', str(length))
        if code == 206:
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        self.end_headers()
        with open(full, 'rb') as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def do_POST(self):
        u = urlparse(self.path)
        name = parse_qs(u.query).get('job', [''])[0]
        if u.path == '/api/stems':
            code, body = start_stems(parse_qs(u.query).get('file', [''])[0])
        elif u.path == '/api/cache/clear':
            code, body = clear_cache(parse_qs(u.query).get('name', [''])[0])
        elif u.path == '/api/start':
            code, body = start_job(name)
        elif u.path == '/api/stop':
            code, body = stop_job(name)
        else:
            code, body = 404, {'error': 'no such endpoint'}
        self.send_json(code, body)

    def log_message(self, fmt, *args):
        pass


if __name__ == '__main__':
    print(f'Serving {LIB} on http://127.0.0.1:{PORT}/music_dashboard.html', flush=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()



