"""Fast Demucs (htdemucs) stem separation with automatic GPU selection.

Splits a track into vocals / drums / bass / other and writes
    DJ Tracks/stems/htdemucs/<track name>/<stem>.wav
the same layout `python -m demucs.separate -n htdemucs` uses, so the DJ Desk finds them.

Why this instead of the stock demucs command:
  * Device: picks the fastest working device automatically, in this order:
        CUDA (NVIDIA, and AMD through a ROCm build of PyTorch), Intel XPU, Apple MPS,
        DirectML (any DirectX 12 GPU on Windows, needs `pip install torch-directml`), CPU.
    If a device fails (driver problem, unsupported op, out of memory) it falls back to the next.
  * Parallel: the track is cut into overlapping ~7.8 s segments and several segments run through
    the model in one batch. On a GPU that keeps the card busy instead of feeding it one segment at
    a time; on CPU it uses every core.
  * Progress: writes stems/logs/<track>.json with the device and segments done, which the
    server passes to the DJ Desk.

Usage:
    python separate_stems.py "Some Track.mp3"         separate one track
    python separate_stems.py --check                  show which device would be used and why
    python separate_stems.py --device cpu FILE        force a device (also: env DJ_STEMS_DEVICE)
    python separate_stems.py --batch 4 FILE           force the batch size (also: env DJ_STEMS_BATCH)
"""
import argparse, json, os, sys, time

CODE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.normpath(os.path.join(CODE, '..', '..', 'DJ Tracks'))  # same library folder as dashboard_server.py
STEMS_DIR = os.path.join(LIB, 'stems')
MODEL_NAME = 'htdemucs'
OVERLAP = 0.25           # same as demucs' default
GB = 1024 ** 3
# Rough GPU memory one htdemucs segment needs during inference (activations + workspace).
# Used only to choose a starting batch size; an out-of-memory error halves it and retries.
GPU_MEM_PER_SEGMENT = 0.75 * GB


def _torch():
    import torch
    return torch


# ---------------------------------------------------------------- device detection
def candidate_devices():
    """All usable accelerators, fastest first, then CPU. Each entry: (key, torch device, label)."""
    torch = _torch()
    out = []
    if torch.cuda.is_available():
        backend = 'ROCm' if getattr(torch.version, 'hip', None) else 'CUDA'
        out.append(('cuda', torch.device('cuda'), f'{torch.cuda.get_device_name(0)} ({backend})'))
    if hasattr(torch, 'xpu') and torch.xpu.is_available():
        out.append(('xpu', torch.device('xpu'), f'{torch.xpu.get_device_name(0)} (Intel XPU)'))
    if getattr(torch.backends, 'mps', None) is not None and torch.backends.mps.is_available():
        out.append(('mps', torch.device('mps'), 'Apple GPU (MPS)'))
    try:
        import torch_directml
        if torch_directml.device_count() > 0:
            out.append(('directml', torch_directml.device(),
                        f'{torch_directml.device_name(0)} (DirectML)'))
    except Exception:
        pass
    out.append(('cpu', torch.device('cpu'), f'CPU ({os.cpu_count()} threads)'))
    return out


def pick_devices(forced=None):
    devs = candidate_devices()
    forced = (forced or os.environ.get('DJ_STEMS_DEVICE') or '').strip().lower()
    if forced and forced != 'auto':
        chosen = [d for d in devs if d[0] == forced]
        if not chosen:
            raise SystemExit(f'Device "{forced}" is not available here. Available: '
                             + ', '.join(d[0] for d in devs))
        # keep CPU as a safety net behind a forced accelerator
        return chosen + ([d for d in devs if d[0] == 'cpu'] if forced != 'cpu' else [])
    return devs


def start_batch(key, device):
    env = os.environ.get('DJ_STEMS_BATCH')
    if env:
        return max(1, int(env))
    torch = _torch()
    if key == 'cuda':
        try:
            free, _ = torch.cuda.mem_get_info(device)
        except Exception:
            free = torch.cuda.get_device_properties(device).total_memory // 2
        return int(max(1, min(16, (free * 0.8) // GPU_MEM_PER_SEGMENT)))
    if key == 'cpu':
        return 1          # one segment already uses every core; batching only adds memory (measured slower)
    return 4              # mps / xpu / directml: no reliable free-memory query, start moderate


def is_oom(err):
    msg = str(err).lower()
    return 'out of memory' in msg or 'outofmemory' in type(err).__name__.lower() or 'mps backend out of memory' in msg


def empty_cache(key):
    torch = _torch()
    try:
        if key == 'cuda':
            torch.cuda.empty_cache()
        elif key == 'mps':
            torch.mps.empty_cache()
        elif key == 'xpu':
            torch.xpu.empty_cache()
    except Exception:
        pass


# ---------------------------------------------------------------- audio io
def load_audio(path, samplerate, channels):
    """Decode any format ffmpeg can read, falling back to soundfile/torchaudio."""
    from demucs.audio import AudioFile, convert_audio
    torch = _torch()
    try:
        return AudioFile(path).read(streams=0, samplerate=samplerate, channels=channels)
    except Exception as ffmpeg_err:
        try:
            import soundfile as sf
            data, sr = sf.read(path, dtype='float32', always_2d=True)
            wav = torch.from_numpy(data.T.copy())
        except Exception:
            try:
                import torchaudio
                wav, sr = torchaudio.load(path)
            except Exception:
                raise RuntimeError(f'Could not read {path}. Is ffmpeg installed? ({ffmpeg_err})')
        return convert_audio(wav, sr, samplerate, channels)


def save_stems(sources, names, samplerate, out_dir):
    """Write each stem to a temp name, then rename, so the server never sees a half-written set."""
    from demucs.audio import save_audio
    os.makedirs(out_dir, exist_ok=True)
    for name, wav in zip(names, sources):
        final = os.path.join(out_dir, name + '.wav')
        tmp = os.path.join(out_dir, name + '.part.wav')
        save_audio(wav, tmp, samplerate=samplerate, clip='rescale', bits_per_sample=16)
        os.replace(tmp, final)


# ---------------------------------------------------------------- separation
class Progress:
    def __init__(self, path, device_label):
        self.path, self.t0 = path, time.time()
        self.info = {'device': device_label, 'done': 0, 'total': 0, 'stage': 'loading',
                     'startedAt': time.strftime('%Y-%m-%d %H:%M:%S')}

    def update(self, **kw):
        self.info.update(kw)
        self.info['elapsed'] = round(time.time() - self.t0, 1)
        tmp = self.path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(self.info, f)
        os.replace(tmp, self.path)


def separate_tensor(model, mix, device, key, batch, progress):
    """Overlap-add separation of `mix` [channels, length], several segments per forward pass.

    Mirrors demucs.apply.apply_model(split=True, shifts=0): same segment length, 25% overlap,
    triangular cross-fade weights and context padding, so the output matches stock demucs.
    """
    torch = _torch()
    from demucs.apply import TensorChunk
    from demucs.utils import center_trim

    channels, length = mix.shape
    seg_len = int(model.samplerate * float(model.segment))
    stride = int((1 - OVERLAP) * seg_len)
    offsets = list(range(0, length, stride))
    weight = torch.cat([torch.arange(1, seg_len // 2 + 1),
                        torch.arange(seg_len - seg_len // 2, 0, -1)]).float()
    weight = weight / weight.max()

    n_src = len(model.sources)
    out = torch.zeros(n_src, channels, length)
    sum_w = torch.zeros(length)
    mix_b = mix[None]                                   # [1, C, L]: TensorChunk expects a batch dim
    progress.update(stage='separating', total=len(offsets), done=0, batch=batch)

    i = 0
    while i < len(offsets):
        group = offsets[i:i + batch]
        chunks = [TensorChunk(mix_b, off, seg_len) for off in group]
        x = torch.cat([c.padded(seg_len) for c in chunks], 0)   # [B, C, seg_len]
        try:
            with torch.no_grad():
                y = model(x.to(device)).float().cpu()         # [B, S, C, seg_len]
        except RuntimeError as err:
            if is_oom(err) and batch > 1:
                empty_cache(key)
                batch = max(1, batch // 2)
                print(f'Out of memory, retrying with batch {batch}', flush=True)
                progress.update(batch=batch)
                continue
            raise
        for j, (c, off) in enumerate(zip(chunks, group)):
            piece = center_trim(y[j:j + 1], c.length)[0]          # [S, C, chunk_len]
            n = piece.shape[-1]
            out[..., off:off + n] += weight[:n] * piece
            sum_w[off:off + n] += weight[:n]
        i += len(group)
        print(f'[{i}/{len(offsets)}] segments', flush=True)
        progress.update(done=i)
    return out / sum_w


def run(track, forced_device=None, batch_override=None, stems_dir=None):
    torch = _torch()
    from demucs.pretrained import get_model

    stems_dir = stems_dir or STEMS_DIR
    track = os.path.abspath(track)
    base = os.path.splitext(os.path.basename(track))[0]
    out_dir = os.path.join(stems_dir, MODEL_NAME, base)
    os.makedirs(os.path.join(stems_dir, 'logs'), exist_ok=True)
    progress = Progress(os.path.join(stems_dir, 'logs', base + '.json'), 'detecting')
    t0 = time.time()

    if os.environ.get('DJ_STEMS_THREADS'):
        torch.set_num_threads(int(os.environ['DJ_STEMS_THREADS']))
    else:
        torch.set_num_threads(os.cpu_count() or 1)

    model = get_model(MODEL_NAME)
    if hasattr(model, 'models'):        # a bag of models: htdemucs is a single model, keep it simple
        model = model.models[0]
    model.eval()

    progress.update(stage='loading')
    wav = load_audio(track, model.samplerate, model.audio_channels)
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    mix = (wav - mean) / std
    print(f'Loaded {base}: {wav.shape[-1] / model.samplerate:.1f} s of audio', flush=True)

    last_err = None
    for key, device, label in pick_devices(forced_device):
        batch = batch_override or start_batch(key, device)
        print(f'Separating on {label}, batch {batch}', flush=True)
        progress.update(device=label, deviceKey=key)
        try:
            model.to(device)
            sources = separate_tensor(model, mix, device, key, batch, progress)
            break
        except Exception as err:          # unsupported op, driver error, etc.: try the next device
            last_err = err
            print(f'{label} failed: {err!r}. Falling back.', flush=True)
            model.to('cpu')
            empty_cache(key)
    else:
        progress.update(stage='error', error=repr(last_err))
        raise last_err

    sources = sources * std + mean
    progress.update(stage='saving')
    save_stems(sources, model.sources, model.samplerate, out_dir)
    secs = time.time() - t0
    progress.update(stage='done', seconds=round(secs, 1))
    print(f'Done in {secs:.1f} s -> {out_dir}', flush=True)
    return out_dir


def check():
    torch = _torch()
    print(f'PyTorch {torch.__version__}', end='')
    print(f', CUDA build {torch.version.cuda}' if torch.version.cuda else '', end='')
    print(f', ROCm build {torch.version.hip}' if getattr(torch.version, 'hip', None) else '')
    devs = pick_devices()
    for i, (key, device, label) in enumerate(devs):
        mark = '->' if i == 0 else '  '
        print(f' {mark} {key:9s} {label}   start batch {start_batch(key, device)}')
    if devs[0][0] == 'cpu':
        print('\nNo GPU is usable, so separation will run on the CPU (several minutes per track).')
        if '+cpu' in torch.__version__ or (sys.platform == 'win32' and not torch.version.cuda):
            print('This PyTorch is a CPU-only build. See documentation/STEMS.md for the one-line install of a GPU build.')


def main():
    p = argparse.ArgumentParser(description='Demucs stem separation with automatic GPU selection.')
    p.add_argument('track', nargs='?')
    p.add_argument('--check', action='store_true', help='show the device that would be used')
    p.add_argument('--device', help='cuda, xpu, mps, directml or cpu (default: auto)')
    p.add_argument('--batch', type=int, help='segments per forward pass (default: auto)')
    p.add_argument('--out', help='stems folder (default: DJ Tracks/stems)')
    a = p.parse_args()
    if a.check:
        return check()
    if not a.track:
        p.error('give a track to separate, or --check')
    run(a.track, a.device, a.batch, a.out)


if __name__ == '__main__':
    main()
