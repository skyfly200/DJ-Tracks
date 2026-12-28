"""Local control server for the DJ Library dashboard.

Serves the library folder (plus the app files beside this script) on http://127.0.0.1:8765 and lets the dashboard start, stop and monitor jobs.
Only 127.0.0.1 is bound. Jobs are whitelisted below; the download command comes from jobs_config.json.

Usage:
    python dashboard_server.py          then open http://127.0.0.1:8765/music_dashboard.html
"""
import hashlib, json, mimetypes, os, re, subprocess, sys, threading, time
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote

CODE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.normpath(os.path.join(CODE, '..', '..', 'DJ Tracks'))  # music + generated data
sys.path.insert(0, CODE)
import cache_utils
import bpm_utils
import analyze_art
import recordings
import icecast_source
PORT = 8765
CONFIG = os.path.join(LIB, 'jobs_config.json')
STATE = os.path.join(LIB, 'jobs_state.json')
RECORDINGS = recordings.Recordings(os.path.join(LIB, 'recording_settings.json'), os.path.normpath(os.path.join(LIB, '..', 'Recordings')))

# name -> (label, argv after python, one_shot)
JOBS = {
    'analyze_basic': ('Basic analysis (BPM, key, loudness)', ['analyze_tracks.py'], False),
    'analyze_advanced': ('Advanced analysis (tonal balance, structure)', ['analyze_advanced.py'], False),
    'analyze_instruments': ('Instrument tagging (YAMNet)', ['analyze_instruments.py'], False),
    'analyze_metadata': ('Metadata (MusicBrainz)', ['analyze_metadata.py'], False),
    'analyze_waveform': ('Waveform and spectrum', ['analyze_waveform.py'], False),
    'export': ('Rebuild dashboard data', ['export_music_data.py'], True),
    'tag_subgenres': ('Label and tag new files', ['tag_subgenres.py'], True),
    'analyze_beats': ('Beat grids', ['analyze_beats.py'], False),
    'infer_genres': ('Infer missing genres', ['infer_genres.py'], True),
    'download': ('Download new music', [], True),
    'fold_bpm': ('Fit BPM to range', ['fix_bpm.py'], True),
    'analyze_lyrics': ('Lyrics (LRCLIB)', ['analyze_lyrics.py'], False),
    'analyze_art': ('Album art (embed covers)', ['analyze_art.py'], False),
    'lyrics_index': ('Lyric search and topics', ['lyrics_index.py'], True),
    'embed': ('Library map (embedding)', ['embed_library.py'], True),
    'track_metadata': ('Structured tags (genre, moods, descriptors)', ['track_metadata.py'], True),
    'similar': ('Similar songs index (Faiss)', ['similar.py'], True),
}

# what each job does, what it writes and what it depends on (shown on the dashboard)
JOB_INFO = {
    'tag_subgenres': {'what': 'Finds new MP3s, labels them with a genre and subgenre (LLM if OPENROUTER_API_KEY is set, otherwise the artist rules) and writes the genre tag.',
                      'writes': 'subgenre_sample.csv, ID3 genre tags', 'needs': 'Run first: every other analysis works from the track list in subgenre_sample.csv.'},
    'analyze_basic': {'what': 'Detects BPM, musical key and loudness for each new track.',
                      'writes': 'analysis.json', 'needs': 'Needs the track list (tag step).'},
    'analyze_beats': {'what': 'Finds the beat positions for the beat grid on the DJ Desk waveforms.',
                      'writes': 'analysis_beats.json', 'needs': 'Uses the BPM from the basic analysis as a hint, so it runs after it.'},
    'infer_genres': {'what': 'Labels tracks the tagger left Unclassified, from the same artist\'s other tracks and from tracks that sound similar. Marked Inferred, never overwrites a real label.',
                     'writes': 'subgenre_sample.csv (Subgenre, Confidence)', 'needs': 'Needs the analyses. For better coverage set OPENROUTER_API_KEY so the tag step can use an LLM.'},
    'analyze_lyrics': {'what': 'Fetches lyrics for each track: from the file tags if present, otherwise from LRCLIB, a free lyrics database. Only the artist and title are sent. Powers lyric search and the Lyrics layer in next-track matching.',
                       'writes': 'analysis_lyrics.json', 'needs': 'Needs internet. Tracks it cannot find are retried a few times; instrumentals are recognised.'},
    'analyze_art': {'what': 'Finds tracks with no cover picture and looks the cover up (Deezer, then iTunes, then MusicBrainz and the Cover Art Archive), then embeds it in the audio file so rekordbox and other software show it too. Only the artist and title are sent. A real cover already in a file is never replaced. YouTube video frames are kept unless the option below is on (the old picture is backed up first).',
                    'writes': 'analysis_art.json, art/ (small copies for the app), art_backup/, and the picture inside each audio file', 'needs': 'Needs internet. Covers are only taken when both the title and the artist match.'},
    'lyrics_index': {'what': 'Builds the lyric search file and a topic vector and keywords for each song, so songs about similar things can be matched.',
                     'writes': 'lyrics_data.js, lyrics_features.json', 'needs': 'Run after the lyrics are fetched.'},
    'embed': {'what': 'Places every track on a 2-D map of the library from its sound (tempo, loudness, tonal balance, instruments) and computes the sound vectors used for matching.',
              'writes': 'embedding.json', 'needs': 'Run after the analyses and the BPM fit.'},
    'fold_bpm': {'what': 'Re-fits every track\'s BPM to the BPM range set on the Basic analysis card by halving or doubling the raw estimate. No audio is re-analysed, so it takes seconds.',
                 'writes': 'analysis.json (bpm, bpm_raw, bpm_window)', 'needs': 'Runs after genres are labelled, because genre windows narrow the range.'},
    'analyze_advanced': {'what': 'Measures tonal balance (sub, bass, mids, air) and splits each track into energy sections.',
                         'writes': 'analysis_advanced.json', 'needs': 'Needs the track list (tag step).'},
    'analyze_instruments': {'what': 'Listens for instruments and sounds with the YAMNet model. The slowest step on a CPU.',
                            'writes': 'analysis_instruments.json', 'needs': 'Needs the track list (tag step).'},
    'analyze_metadata': {'what': 'Fills gaps in release date, artist country, genres and influences from MusicBrainz. Only empty fields are filled. Needs internet and is rate limited (1 request per second), so it is slow.',
                         'writes': 'analysis_metadata.json', 'needs': 'Needs internet. Tracks MusicBrainz cannot match stay blank.'},
    'analyze_waveform': {'what': 'Computes the waveform peaks and spectrum used by the DJ Desk and the player bar.',
                         'writes': 'analysis_waveform.json', 'needs': 'Needs the track list (tag step).'},
    'track_metadata': {'what': 'Combines the analyses into structured tags: genre, subgenres, moods and descriptors.',
                       'writes': 'track_metadata.json', 'needs': 'Run after the analyses so BPM, key and instruments are included.'},
    'similar': {'what': 'Builds the nearest-neighbour index behind the similar-songs lists.',
                'writes': 'similar_songs.json', 'needs': 'Run after the analyses.'},
    'export': {'what': 'Merges every analysis into the file the dashboard and DJ Desk read. Nothing shows up in the app until this has run.',
               'writes': 'music_data.js, tracks_data/', 'needs': 'Runs automatically after any job that finishes successfully.'},
    'download': {'what': 'Downloads the new tracks from your playlist with yt-dlp as MP3s with tags and cover art. Videos already in archive.txt are skipped, so only new ones come down. Afterwards run all analysis to label and analyse them.',
                 'writes': 'new audio files in DJ Tracks, archive.txt', 'needs': 'Close the browser you pick for cookies first, or choose "none". Needs Node.js and FFmpeg installed.'},
}
# run-all order. A failing step is recorded and the run carries on, so the export always happens.
PIPELINE = ['tag_subgenres', 'analyze_basic', 'analyze_beats', 'analyze_advanced', 'analyze_instruments',
            'analyze_waveform', 'analyze_lyrics', 'analyze_art', 'infer_genres', 'fold_bpm', 'embed', 'lyrics_index', 'analyze_metadata', 'similar',
            'track_metadata', 'export']
# jobs that cache per-track results and accept --refresh; the others always rebuild or retry on their own
REFRESHABLE = {'analyze_art', 'analyze_lyrics', 'analyze_basic', 'analyze_beats', 'analyze_advanced', 'analyze_instruments', 'analyze_waveform', 'analyze_metadata'}
JOB_CACHE = {'analyze_art': 'analysis_art.json', 'analyze_lyrics': 'analysis_lyrics.json', 'analyze_basic': 'analysis.json', 'analyze_beats': 'analysis_beats.json', 'analyze_advanced': 'analysis_advanced.json',
             'analyze_instruments': 'analysis_instruments.json', 'analyze_metadata': 'analysis_metadata.json',
             'analyze_waveform': 'analysis_waveform.json'}
# jobs whose results only reach the app through an export
AUTO_EXPORT = {'tag_subgenres', 'analyze_basic', 'analyze_beats', 'analyze_advanced', 'analyze_instruments', 'analyze_metadata',
               'analyze_waveform', 'analyze_lyrics', 'analyze_art', 'infer_genres', 'fold_bpm', 'embed', 'lyrics_index', 'track_metadata', 'similar'}
STATE_LOCK = threading.RLock()
PIPE = {'running': False, 'steps': [], 'current': None, 'startedAt': None, 'endedAt': None, 'stop': False, 'proc': None}
DATA_FILE = os.path.join(LIB, 'music_data.js')


def NOW():
    return time.strftime('%Y-%m-%d %H:%M:%S')

PROGRESS = re.compile(r'\[(\d+)/(\d+)\]|Downloading (?:item|video) (\d+) of (\d+)')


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


def _age(ts):
    try:
        return time.time() - time.mktime(time.strptime(ts, '%Y-%m-%d %H:%M:%S'))
    except Exception:
        return None


_STATS = {}


def _csv_files():
    p = os.path.join(LIB, 'subgenre_sample.csv')
    try:
        mt = os.path.getmtime(p)
        if _STATS.get('csv', (None,))[0] != mt:
            import csv as _csv
            with open(p, encoding='utf-8-sig', newline='') as f:
                _STATS['csv'] = (mt, [r['File'] for r in _csv.DictReader(f)])
        return _STATS['csv'][1]
    except Exception:
        return []


def bpm_info():
    """Current BPM range setting plus how many tracks sit outside it (memoised on the file times)."""
    st = bpm_utils.load_settings()
    p = os.path.join(LIB, 'analysis.json')
    try:
        mt = (os.path.getmtime(p), st['min'], st['max'])
        if _STATS.get('bpm', (None,))[0] != mt:
            with open(p, encoding='utf-8') as f:
                vals = [v['bpm'] for v in json.load(f).values() if isinstance(v, dict) and v.get('bpm')]
            _STATS['bpm'] = (mt, {'total': len(vals), 'outside': sum(1 for b in vals if not (st['min'] <= b <= st['max'])),
                                  'lowest': min(vals) if vals else None, 'highest': max(vals) if vals else None})
        extra = _STATS['bpm'][1]
    except Exception:
        extra = {'total': 0, 'outside': 0, 'lowest': None, 'highest': None}
    return dict(st, **extra, limits=list(bpm_utils.LIMITS), minSpan=bpm_utils.MIN_SPAN)


def set_bpm_range(query):
    if PIPE['running']:
        return 409, {'error': 'a full analysis run is in progress; stop it first'}
    try:
        st = bpm_utils.save_settings({'min': query.get('min', [''])[0], 'max': query.get('max', [''])[0],
                                      'genre_windows': query.get('genre', ['1'])[0] == '1'})
    except (ValueError, TypeError) as e:
        return 400, {'error': str(e) or 'Enter the BPM range as two numbers'}
    code, body = start_job('fold_bpm')      # re-fit every track now; an export follows automatically
    if code == 409:                           # already running: the new range is saved, the next run picks it up
        return 200, {'saved': st, 'note': 'saved; a re-fit is already running'}
    return code, dict(body, saved=st)


def art_info():
    return analyze_art.load_settings()


def set_art_settings(query):
    if PIPE['running']:
        return 409, {'error': 'a full analysis run is in progress; stop it first'}
    st = {'replaceThumbnails': query.get('replaceThumbnails', ['0'])[0] == '1'}
    analyze_art.save_settings(st)
    return 200, {'saved': st}


DETAIL_DIR = os.path.join(LIB, 'tracks_detail')
_DETAIL_LOCK = threading.Lock()
DETAIL_COLS, DETAIL_BINS = 480, 48


def track_detail(name):
    """Fine energy curve and mel spectrogram ('waterfall') for one track, computed once and cached on disk."""
    name = os.path.basename(name or '')
    path = os.path.join(LIB, name)
    if not name or not os.path.isfile(path):
        return 404, {'error': 'track not found'}
    cache_path = os.path.join(DETAIL_DIR, hashlib.sha1(name.encode('utf-8')).hexdigest()[:16] + '.json')
    if os.path.exists(cache_path):
        return 200, load_json(cache_path, {})
    with _DETAIL_LOCK:                         # one at a time: each takes a few seconds of CPU
        if os.path.exists(cache_path):
            return 200, load_json(cache_path, {})
        try:
            import numpy as np
            import librosa
            y, sr = librosa.load(path, sr=22050, mono=True)
            hop = max(512, len(y) // DETAIL_COLS)
            S = librosa.feature.melspectrogram(y=y, sr=sr, n_fft=2048, hop_length=hop, n_mels=DETAIL_BINS, fmax=11025)[:, :DETAIL_COLS]
            db = librosa.power_to_db(S, ref=np.max, top_db=70)
            q = np.clip((db + 70) / 70 * 255, 0, 255).astype(np.uint8)
            rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0][:S.shape[1]]
            e = 20 * np.log10(rms + 1e-6)
            lo, hi = np.percentile(e, 2), np.percentile(e, 99)
            e = np.clip((e - lo) / max(1e-6, hi - lo), 0, 1.15)
            e = np.convolve(np.pad(e, 1, mode='edge'), np.ones(3) / 3, mode='valid')
            out = {'cols': int(q.shape[1]), 'bins': DETAIL_BINS, 'duration': round(len(y) / sr, 2),
                   'energy': [round(float(x), 3) for x in e], 'spec': q.T.tolist()}
        except Exception as ex:
            return 500, {'error': f'could not analyse this track: {ex}'}
        os.makedirs(DETAIL_DIR, exist_ok=True)
        tmp = cache_path + '.%d.tmp' % os.getpid()
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(out, f, separators=(',', ':'))
        os.replace(tmp, cache_path)
        return 200, out


DOWNLOADER = os.path.normpath(os.path.join(CODE, '..', 'downloader'))
DL_SETTINGS = os.path.join(LIB, 'download_settings.json')
BROWSERS = ['brave', 'chrome', 'edge', 'firefox', 'none']


def dl_settings():
    st = {'url': '', 'browser': 'brave'}   # the link is entered on the Download card and kept in download_settings.json
    saved = load_json(DL_SETTINGS, {})
    for k in st:
        if isinstance(saved.get(k), str) and saved[k].strip():
            st[k] = saved[k].strip()
    return st


def save_dl_settings(query):
    url = (query.get('url', [''])[0] or '').strip()
    browser = (query.get('browser', ['brave'])[0] or '').strip().lower()
    if not re.match(r'^https?://\S+$', url):
        return 400, {'error': 'Enter the playlist or video link, starting with https://'}
    if browser not in BROWSERS:
        return 400, {'error': 'Pick one of: ' + ', '.join(BROWSERS)}
    with open(DL_SETTINGS, 'w', encoding='utf-8') as f:
        json.dump({'url': url, 'browser': browser}, f, indent=1)
    return 200, {'saved': dl_settings()}


def dl_exe():
    return os.path.join(DOWNLOADER, 'yt-dlp.exe')


def dl_info():
    st = dl_settings()
    archive = os.path.join(DOWNLOADER, 'archive.txt')
    try:
        with open(archive, encoding='utf-8', errors='replace') as f:
            known = sum(1 for line in f if line.strip())
    except OSError:
        known = 0
    return dict(st, browsers=BROWSERS, tool=os.path.exists(dl_exe()), archived=known)


def sync_archive():
    """Make archive.txt list every video already in the library, so yt-dlp never downloads one again.

    archive.txt only knows videos downloaded since it was created, but the library also holds older downloads. Their ids are
    in the [id] part of many file names and at the start of every .info.json. Returns how many ids were added."""
    archive = os.path.join(DOWNLOADER, 'archive.txt')
    try:
        with open(archive, encoding='utf-8', errors='replace') as f:
            text = f.read()
    except OSError:
        text = ''
    have = set(re.findall(r'^youtube (\S+)', text, re.M))
    found = set()
    try:
        names = os.listdir(LIB)
    except OSError:
        return 0
    for n in names:
        if n.lower().endswith(('.mp3', '.m4a', '.info.json')):
            found.update(re.findall(r'\[([A-Za-z0-9_-]{11})\]', n))
        if n.lower().endswith('.info.json'):
            try:
                with open(os.path.join(LIB, n), 'rb') as f:
                    m = re.search(rb'"id":\s*"([A-Za-z0-9_-]{11})"', f.read(2000))
                if m:
                    found.add(m.group(1).decode())
            except OSError:
                pass
    add = sorted(found - have)
    if add:
        with open(archive, 'a', encoding='utf-8', newline='\n') as f:
            if text and not text.endswith('\n'):
                f.write('\n')
            f.writelines(f'youtube {i}\n' for i in add)
    return len(add)


def download_command():
    """An explicit download_command in jobs_config.json still wins; otherwise build the yt-dlp command from the saved settings."""
    cfg = load_json(CONFIG, {})
    if cfg.get('download_command'):
        return cfg['download_command'], None
    if not os.path.exists(dl_exe()):
        return None, 'yt-dlp.exe is missing from code/downloader. Download it from github.com/yt-dlp/yt-dlp/releases and put it there.'
    st = dl_settings()
    if not st['url']:
        return None, 'Set the playlist link on the Download card first.'
    argv = [dl_exe(), '--encoding', 'utf-8', '--js-runtimes', 'node']
    if st['browser'] != 'none':
        argv += ['--cookies-from-browser', st['browser']]
    argv += ['-x', '--audio-format', 'mp3', '--audio-quality', '2', '--embed-metadata', '--embed-thumbnail',
             '--output', '%(artist,creator,uploader|Unknown Artist)s - %(track,title)s [%(id)s].%(ext)s',
             '--download-archive', os.path.join(DOWNLOADER, 'archive.txt'), '--write-info-json', '--newline',
             '-P', LIB, st['url']]
    return argv, None


def cache_info(name):
    fn = JOB_CACHE.get(name)
    if not fn:
        return None
    p = os.path.join(LIB, fn)
    if not os.path.exists(p):
        return {'file': fn, 'exists': False, 'size': 0, 'modified': None, 'entries': 0, 'complete': 0, 'incomplete': 0, 'gaveUp': 0,
                'missing': len(_csv_files())}
    mt = os.path.getmtime(p)
    key = ('stats', fn)
    if _STATS.get(key, (None,))[0] != mt:
        try:
            with open(p, encoding='utf-8') as f:
                st = cache_utils.cache_stats(fn, json.load(f), _csv_files())
        except Exception:
            st = {'entries': 0, 'complete': 0, 'incomplete': 0, 'gaveUp': 0, 'missing': 0}
        _STATS[key] = (mt, st)
    st = dict(_STATS[key][1])
    st.update({'file': fn, 'exists': True, 'size': os.path.getsize(p),
               'modified': time.strftime('%Y-%m-%d %H:%M', time.localtime(mt))})
    return st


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
            done, total = (int(m.group(1)), int(m.group(2))) if m.group(1) else (int(m.group(3)), int(m.group(4)))
        if line.strip():
            last = line.strip()
    running = alive(info.get('pid'))
    exit_code = info.get('exit')
    if running:
        status = 'running'
    elif not info.get('pid'):
        status = 'idle'
    elif name == 'download' and exit_code == 1 and not info.get('stopped'):
        status = 'finished'          # some videos could not be downloaded (private or removed); see the output
    elif exit_code not in (None, 0):
        status = 'stopped' if info.get('stopped') else 'failed'
    else:
        status = 'finished'
    started, ended = info.get('startedAt'), info.get('endedAt')
    elapsed = eta = None
    age = _age(started) if started else None
    if age is not None:
        end_age = _age(ended) if ended else None
        if end_age is not None:
            elapsed = int(age - end_age)
        elif running:
            elapsed = int(age)
    if running and elapsed and done and total and done < total:
        eta = int((total - done) * elapsed / done)
    meta = JOB_INFO.get(name, {})
    return {
        'name': name, 'label': label, 'oneShot': one_shot, 'running': running, 'status': status,
        'done': done, 'total': total, 'lastLine': last[-200:], 'startedAt': started, 'endedAt': ended,
        'exit': exit_code, 'elapsed': elapsed, 'eta': eta,
        'what': meta.get('what', ''), 'writes': meta.get('writes', ''), 'needs': meta.get('needs', ''),
        'tail': [l[-200:] for l in log_lines if l.strip()][-6:],
        'refreshable': name in REFRESHABLE, 'cache': cache_info(name),
    }


def update_state(name, **fields):
    with STATE_LOCK:
        state = load_json(STATE, {})
        state.setdefault(name, {}).update(fields)
        save_state(state)


def _spawn(name, refresh=False):
    """Start a job process. Returns (http code, body, Popen or None). refresh=True redoes everything, ignoring the cache."""
    if name not in JOBS and name != 'download':
        return 404, {'error': 'unknown job'}, None
    state = load_json(STATE, {})
    if alive(state.get(name, {}).get('pid')):
        return 409, {'error': 'already running'}, None
    if name == 'download':
        sync_archive()           # never re-download what the library already has
        argv, why = download_command()
        if not argv:
            return 400, {'error': why}, None
    else:
        argv = [sys.executable, '-u', '-X', 'utf8', os.path.join(CODE, JOBS[name][1][0])]
        if refresh and name in REFRESHABLE:
            argv.append('--refresh')
    log = open(os.path.join(LIB, f'{name}_server.log'), 'w', encoding='utf-8')
    try:
        proc = subprocess.Popen(argv, cwd=LIB, stdout=log, stderr=subprocess.STDOUT)
    except OSError as e:
        log.close()
        return 500, {'error': f'could not start: {e}'}, None
    update_state(name, pid=proc.pid, startedAt=NOW(), endedAt=None, exit=None, stopped=False)
    proc._log = log
    return 200, {'started': name, 'pid': proc.pid}, proc


def _finish(name, proc):
    code = proc.wait()
    try:
        proc._log.close()
    except Exception:
        pass
    update_state(name, endedAt=NOW(), exit=code)
    return code


def _watch(name, proc):
    """Wait for a single job; if it succeeded, refresh the app data with an export."""
    code = _finish(name, proc)
    if code == 0 and name in AUTO_EXPORT and not PIPE['running']:
        _, _, p = _spawn('export')
        if p:
            _finish('export', p)


def start_job(name, refresh=False):
    if PIPE['running']:
        return 409, {'error': 'a full analysis run is in progress; stop it first'}
    code, body, proc = _spawn(name, refresh)
    if proc:
        threading.Thread(target=_watch, args=(name, proc), daemon=True).start()
    return code, body


def run_pipeline(refresh=False, names=None):
    steps = [{'name': n, 'label': JOBS[n][0], 'status': 'pending', 'exit': None} for n in (names or PIPELINE)]
    PIPE.update(running=True, steps=steps, current=None, startedAt=NOW(), endedAt=None, stop=False, proc=None, refresh=refresh)
    try:
        for st in steps:
            if PIPE['stop']:
                st['status'] = 'skipped'
                continue
            PIPE['current'] = st['name']
            st['status'] = 'running'
            code, body, proc = _spawn(st['name'], refresh)
            if not proc:
                st['status'], st['error'] = 'failed', body.get('error')
                continue
            PIPE['proc'] = proc
            rc = _finish(st['name'], proc)
            st['exit'] = rc
            st['status'] = 'stopped' if PIPE['stop'] else ('done' if rc == 0 else 'failed')
    finally:
        PIPE.update(running=False, current=None, endedAt=NOW(), proc=None)


def start_pipeline(refresh=False, download=False):
    if PIPE['running']:
        return 409, {'error': 'a full analysis run is already in progress'}
    state = load_json(STATE, {})
    busy = [n for n in (['download'] if download else []) + PIPELINE if alive(state.get(n, {}).get('pid'))]
    if busy:
        return 409, {'error': f'{JOBS[busy[0]][0]} is already running; wait for it or stop it first'}
    PIPE['running'] = True   # claim before the thread starts so a second click is rejected
    names = (['download'] if download else []) + PIPELINE
    PIPE['steps'] = [{'name': n, 'label': JOBS[n][0], 'status': 'pending', 'exit': None} for n in names]
    threading.Thread(target=run_pipeline, args=(refresh, names), daemon=True).start()
    return 200, {'started': 'pipeline', 'steps': names, 'refresh': refresh}


def stop_pipeline():
    if not PIPE['running']:
        return 200, {'stopped': 'pipeline', 'note': 'not running'}
    PIPE['stop'] = True
    proc = PIPE.get('proc')
    if proc and proc.poll() is None:
        subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True)
    return 200, {'stopped': 'pipeline'}


def pipeline_status():
    p = {k: v for k, v in PIPE.items() if k != 'proc'}
    p['steps'] = [dict(x) for x in PIPE['steps']]
    return p


def stop_job(name):
    state = load_json(STATE, {})
    pid = state.get(name, {}).get('pid')
    if not alive(pid):
        return 200, {'stopped': name, 'note': 'not running'}
    update_state(name, stopped=True)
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
        try:
            att = cache_utils._load_attempts()
            if att.pop(name, None) is not None:
                with open(cache_utils.ATTEMPTS_PATH, 'w', encoding='utf-8') as f:
                    json.dump(att, f, indent=1)
        except Exception:
            pass
        return 200, {'cleared': name}
    return 200, {'cleared': name, 'note': 'already empty'}


# ---- on-demand stem separation (Demucs htdemucs via separate_stems.py, GPU when available) ----
STEMS_DIR = os.path.join(LIB, 'stems')
STEM_NAMES = ['vocals', 'drums', 'bass', 'other']
STEM_DEVICES = ('auto', 'cpu')   # auto: GPU when one works, else CPU


def stem_device():
    v = load_json(os.path.join(STEMS_DIR, 'settings.json'), {}).get('device')
    return v if v in STEM_DEVICES else 'auto'


def set_stem_device(query):
    v = query.get('device', [''])[0]
    if v not in STEM_DEVICES:
        return 400, {'error': 'device must be one of: ' + ', '.join(STEM_DEVICES)}
    os.makedirs(STEMS_DIR, exist_ok=True)
    path = os.path.join(STEMS_DIR, 'settings.json')
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump({'device': v}, f)
    os.replace(path + '.tmp', path)
    return 200, {'device': v}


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
        # separate_stems.py writes its device and segment progress here
        prog = load_json(os.path.join(STEMS_DIR, 'logs', base + '.json'), {})
        return {'status': 'running', 'device': prog.get('device'), 'deviceKey': prog.get('deviceKey'),
                'done': prog.get('done'), 'total': prog.get('total'), 'stage': prog.get('stage')}
    return {'status': 'none'}


def start_stems(name):
    if not os.path.isfile(os.path.join(LIB, name)):
        return 404, {'error': 'track not found'}
    st = stems_status(name)
    if st['status'] != 'none':
        return 200, st
    os.makedirs(os.path.join(STEMS_DIR, 'logs'), exist_ok=True)
    log = open(os.path.join(STEMS_DIR, 'logs', _stem_base(name) + '.log'), 'w', encoding='utf-8')
    # separate_stems.py picks the GPU automatically (CUDA/ROCm/XPU/MPS/DirectML, else CPU) and
    # batches segments; it writes the same stems/htdemucs/<track>/<stem>.wav layout as demucs.separate
    try:
        os.remove(os.path.join(STEMS_DIR, 'logs', _stem_base(name) + '.json'))
    except OSError:
        pass
    # 'auto' passes nothing, so the DJ_STEMS_DEVICE override still applies
    device = ['--device', 'cpu'] if stem_device() == 'cpu' else []
    proc = subprocess.Popen([sys.executable, '-X', 'utf8', os.path.join(CODE, 'separate_stems.py'),
                             os.path.join(LIB, name), '--out', STEMS_DIR, *device],
                            cwd=LIB, stdout=log, stderr=subprocess.STDOUT)
    state = load_json(STATE, {})
    state['stems:' + name] = {'pid': proc.pid, 'startedAt': time.strftime('%Y-%m-%d %H:%M:%S')}
    save_state(state)
    return 200, {'status': 'running'}


STREAM = {'src': None}
STREAM_LOCK = threading.Lock()


def stream_status():
    src = STREAM['src']
    return src.status() if src else {'state': 'idle', 'message': '', 'attempt': 0, 'restart': 0, 'bytes': 0, 'seconds': 0, 'target': ''}


def stream_start(cfg):
    """Starts (or replaces) the Icecast session. The password lives only inside the source object."""
    try:
        src = icecast_source.IcecastSource(cfg)
    except icecast_source.ConfigError as e:
        return 400, {'error': str(e)}
    with STREAM_LOCK:
        old, STREAM['src'] = STREAM['src'], src
    if old:
        old.stop()
    src.start()
    return 200, src.status()


def stream_stop():
    with STREAM_LOCK:
        src, STREAM['src'] = STREAM['src'], None
    if src:
        src.stop()
    return 200, stream_status()


def stream_data(body, header):
    src = STREAM['src']
    if not src:
        return 409, {'error': 'Not streaming.'}
    src.push(body, header)
    return 200, src.status()


LOCAL_HOSTS = ('127.0.0.1', 'localhost')


def request_refusal(method, headers, port):
    """Why a request must be refused, or None. Binding to 127.0.0.1 is not enough: a web site open in the user's browser
    can still send requests here, so the server only takes them from its own pages (or from non-browser tools)."""
    ours = {f'{h}:{port}' for h in LOCAL_HOSTS}
    host = headers.get('Host')
    if host is not None and host.strip().lower() not in ours:
        return 'unknown host'        # a web site's name pointed at 127.0.0.1 (DNS rebinding)
    origin = headers.get('Origin')
    site = headers.get('Sec-Fetch-Site')
    if method in ('GET', 'HEAD'):
        # following a link to the dashboard is fine; another site loading our files or framing the page is not
        opened = headers.get('Sec-Fetch-Mode') == 'navigate' and headers.get('Sec-Fetch-Dest') == 'document'
        if site in ('cross-site', 'same-site') and not opened:
            return 'request from another site'
        return None
    if origin is not None and origin.strip().lower() not in {'http://' + h for h in ours}:
        return 'request from another site'
    if site in ('cross-site', 'same-site'):
        return 'request from another site'
    return None


def inside(path, folder):
    """True when the normalised path is below folder. A plain prefix test would also accept a sibling "DJ Tracks old"."""
    return os.path.normcase(path).startswith(os.path.normcase(os.path.join(folder, '')))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=LIB, **kw)

    def refused(self):
        why = request_refusal(self.command, self.headers, self.server.server_address[1])
        if not why:
            return False
        try:                                  # read a small body first, so the client gets the answer and not a reset
            n = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            n = 0
        if 0 < n <= icecast_source.MAX_CHUNK:
            self.rfile.read(n)
        self.close_connection = True
        self.send_json(403, {'error': 'refused: ' + why})
        return True

    def do_HEAD(self):
        if not self.refused():
            super().do_HEAD()

    def send_json(self, code, obj):
        body = json.dumps(obj).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.refused():
            return
        u = urlparse(self.path)
        if u.path == '/api/stream':
            return self.send_json(200, stream_status())
        if u.path == '/api/stems':
            file = parse_qs(u.query).get('file', [''])[0]
            return self.send_json(200, stems_status(file))
        if u.path == '/api/record-settings':
            return self.send_json(200, RECORDINGS.settings())
        if u.path == '/api/stem-settings':
            return self.send_json(200, {'device': stem_device()})
        if u.path == '/api/detail':
            code, body = track_detail(parse_qs(u.query).get('file', [''])[0])
            return self.send_json(code, body)
        if u.path == '/api/cache':
            return self.send_json(200, {'caches': cache_list()})
        if u.path == '/api/jobs':
            state = load_json(STATE, {})
            jobs = [job_status(n, state) for n in JOBS]
            try:
                data_mtime = os.path.getmtime(DATA_FILE)
            except OSError:
                data_mtime = None
            return self.send_json(200, {'jobs': jobs, 'time': time.strftime('%H:%M:%S'),
                                        'pipeline': pipeline_status(), 'dataMtime': data_mtime, 'bpm': bpm_info(), 'dl': dl_info(), 'art': art_info()})
        if u.path.startswith('/api/'):
            return self.send_json(404, {'error': 'no such endpoint'})
        return self.serve_file(u.path)

    def serve_file(self, url_path):
        """Serve a library file with HTTP Range support so the browser can seek in audio."""
        rel = unquote(url_path).lstrip('/')
        full = os.path.normpath(os.path.join(LIB, rel))
        if not os.path.isfile(full):  # html/css/js live next to this script, not in the music folder
            full = os.path.normpath(os.path.join(CODE, rel))
        if not (inside(full, LIB) or inside(full, CODE)) or not os.path.isfile(full):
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
        if self.refused():
            return
        u = urlparse(self.path)
        name = parse_qs(u.query).get('job', [''])[0]
        if u.path in ('/api/stream/start', '/api/stream/data'):
            try:
                n = int(self.headers.get('Content-Length') or 0)
            except ValueError:
                n = -1
            if not 0 <= n <= icecast_source.MAX_CHUNK:
                return self.send_json(413, {'error': 'body too large'})
            raw = self.rfile.read(n)
            if u.path == '/api/stream/data':
                code, body = stream_data(raw, parse_qs(u.query).get('header', [''])[0] == '1')
            else:
                try:
                    cfg = json.loads(raw.decode('utf-8'))
                except ValueError:
                    return self.send_json(400, {'error': 'bad JSON'})
                code, body = stream_start(cfg)
            return self.send_json(code, body)
        if u.path == '/api/stream/stop':
            return self.send_json(*stream_stop())
        if u.path == '/api/stems':
            code, body = start_stems(parse_qs(u.query).get('file', [''])[0])
        elif u.path == '/api/record-settings':
            code, body = RECORDINGS.set_folder(parse_qs(u.query).get('dir', [''])[0])
        elif u.path == '/api/record/start':
            code, body = RECORDINGS.start(parse_qs(u.query).get('name', [''])[0])
        elif u.path == '/api/record/chunk':
            try:
                n = int(self.headers.get('Content-Length') or 0)
            except ValueError:
                n = -1
            if n < 0 or n > recordings.MAX_CHUNK:
                code, body = 413, {'error': 'chunk too large'}
            else:
                code, body = RECORDINGS.chunk(parse_qs(u.query).get('id', [''])[0], self.rfile.read(n))
        elif u.path == '/api/record/stop':
            code, body = RECORDINGS.stop(parse_qs(u.query).get('id', [''])[0])
        elif u.path == '/api/stem-settings':
            code, body = set_stem_device(parse_qs(u.query))
        elif u.path == '/api/cache/clear':
            code, body = clear_cache(parse_qs(u.query).get('name', [''])[0])
        elif u.path == '/api/start':
            code, body = start_job(name, parse_qs(u.query).get('refresh', [''])[0] == '1')
        elif u.path == '/api/stop':
            code, body = stop_job(name)
        elif u.path == '/api/bpm-range':
            code, body = set_bpm_range(parse_qs(u.query))
        elif u.path == '/api/art-settings':
            code, body = set_art_settings(parse_qs(u.query))
        elif u.path == '/api/download-settings':
            code, body = save_dl_settings(parse_qs(u.query))
        elif u.path == '/api/run-all':
            q = parse_qs(u.query)
            code, body = start_pipeline(q.get('refresh', [''])[0] == '1', q.get('download', [''])[0] == '1')
        elif u.path == '/api/run-all/stop':
            code, body = stop_pipeline()
        else:
            code, body = 404, {'error': 'no such endpoint'}
        self.send_json(code, body)

    def log_message(self, fmt, *args):
        pass


if __name__ == '__main__':
    print(f'Serving {LIB} on http://127.0.0.1:{PORT}/music_dashboard.html', flush=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()



