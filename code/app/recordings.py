"""Show recordings: the browser sends the mains mix in small chunks and this appends them to a file as they arrive,
so a closed window or a crash keeps everything up to the last chunk. Kept apart from the Icecast streaming code."""
import json, os, re, threading, uuid

DEFAULT_DIR_NAME = 'Recordings'
MAX_CHUNK = 16 * 1024 * 1024


def safe_name(name):
    """A plain file name ending .webm; anything else in the request is dropped."""
    base = re.sub(r'[^A-Za-z0-9._ -]', '_', os.path.basename(str(name or ''))).strip(' .')
    base = re.sub(r'\.webm$', '', base, flags=re.I) or 'show'
    return base[:80] + '.webm'


def unique_path(folder, name):
    path = os.path.join(folder, name)
    stem, ext = os.path.splitext(name)
    n = 2
    while os.path.exists(path):
        path = os.path.join(folder, f'{stem}-{n}{ext}')
        n += 1
    return path


class Recordings:
    def __init__(self, settings_file, default_dir):
        self.settings_file = settings_file
        self.default_dir = default_dir
        self.lock = threading.Lock()
        self.open = {}   # id -> [path, file handle, bytes]

    def folder(self):
        try:
            with open(self.settings_file, encoding='utf-8') as f:
                d = json.load(f).get('dir')
        except (OSError, ValueError):
            d = None
        return d if d and os.path.isabs(d) else self.default_dir

    def settings(self):
        return {'dir': self.folder(), 'default': self.default_dir}

    def set_folder(self, d):
        d = (d or '').strip()
        if not d:       # empty means back to the default
            try:
                os.remove(self.settings_file)
            except OSError:
                pass
            return 200, self.settings()
        if not os.path.isabs(d):
            return 400, {'error': 'Use a full folder path, for example E:\\DJ Library\\Recordings.'}
        try:
            os.makedirs(d, exist_ok=True)
            probe = os.path.join(d, f'.write-test-{uuid.uuid4().hex}')
            with open(probe, 'wb'):
                pass
            os.remove(probe)
        except OSError as e:
            return 400, {'error': f'Cannot write to that folder: {e.strerror or e}'}
        tmp = self.settings_file + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump({'dir': os.path.normpath(d)}, f)
        os.replace(tmp, self.settings_file)
        return 200, self.settings()

    def start(self, name):
        folder = self.folder()
        try:
            os.makedirs(folder, exist_ok=True)
            with self.lock:
                path = unique_path(folder, safe_name(name))
                f = open(path, 'xb')
        except OSError as e:
            return 500, {'error': f'Cannot create the recording: {e.strerror or e}'}
        rid = uuid.uuid4().hex
        with self.lock:
            self.open[rid] = [path, f, 0]
        return 200, {'id': rid, 'name': os.path.basename(path), 'path': path}

    def chunk(self, rid, data):
        if len(data) > MAX_CHUNK:
            return 413, {'error': 'chunk too large'}
        with self.lock:
            rec = self.open.get(rid)
            if not rec:
                return 404, {'error': 'no such recording'}
            try:
                rec[1].write(data)
                rec[1].flush()      # in the OS even if this process dies
            except OSError as e:
                return 500, {'error': f'Write failed: {e.strerror or e}'}
            rec[2] += len(data)
            return 200, {'bytes': rec[2]}

    def stop(self, rid):
        with self.lock:
            rec = self.open.pop(rid, None)
        if not rec:
            return 404, {'error': 'no such recording'}
        try:
            rec[1].flush()
            os.fsync(rec[1].fileno())
        except OSError:
            pass
        rec[1].close()
        return 200, {'path': rec[0], 'bytes': rec[2]}
