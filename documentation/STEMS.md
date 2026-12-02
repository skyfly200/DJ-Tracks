# Stem separation on the GPU

The DJ Desk's **Stems** button splits a track into vocals, drums, bass and other with
Demucs (`htdemucs`). `dashboard_server.py` runs `code/app/separate_stems.py` for this, which:

- picks the fastest working device automatically: **CUDA** (NVIDIA, or AMD with a ROCm build of
  PyTorch), **Intel XPU**, **Apple MPS**, **DirectML** (Windows, any DirectX 12 GPU), then **CPU**.
  If a device errors out it falls back to the next one, so a separation always finishes.
- runs several 7.8 s segments through the model in one batch on a GPU, sized from free VRAM,
  and halves the batch automatically if the card runs out of memory.
- writes progress to `DJ Tracks/stems/logs/<track>.json`; the deck shows the device and a percentage.

The output is the same as `python -m demucs.separate -n htdemucs`, in the same `DJ Tracks/stems/htdemucs/` folder,
so stems you already separated keep working.

## Which device am I using?

```
npm run stems:check
```

(same as `python -X utf8 code/app/separate_stems.py --check`)

If this prints `-> cpu` on a machine with a graphics card, your PyTorch is a CPU-only build.
That is what `pip install demucs` gives you on Windows by default, and it is the usual reason
separation takes minutes.

## Turning on the GPU

Install a GPU build of PyTorch into the same Python that runs `dashboard_server.py`.
The exact command for your setup is on https://pytorch.org/get-started/locally/; typical ones:

| GPU | Command |
| --- | --- |
| NVIDIA (Windows or Linux) | `pip install --upgrade --force-reinstall torch torchaudio --index-url https://download.pytorch.org/whl/cu128` |
| Older NVIDIA, Maxwell or Pascal (GTX 900/10 series, MX150/MX250), Python 3.10 | `pip install "torch==2.14.1+cu126" "torchaudio==2.11.0+cu126" --index-url https://download.pytorch.org/whl/cu126` |
| AMD on Linux | the ROCm command from pytorch.org (`--index-url https://download.pytorch.org/whl/rocm…`) |
| Apple Silicon Mac | nothing to do, the standard build uses the GPU (MPS) |
| AMD or Intel on Windows | `pip install torch-directml` (experimental; falls back to CPU if Demucs hits an unsupported op) |

Then run `npm run stems:check` again and restart the dashboard server.

Rough speed for a 4-minute track: a few minutes on a laptop CPU, around 10 to 20 seconds on a
recent NVIDIA card.

## Choosing GPU or CPU

In the DJ Desk, Settings → Stem separation → **Run on**: *GPU when available* (default) or *CPU only*.

## Overrides

| Setting | Effect |
| --- | --- |
| `DJ_STEMS_DEVICE=cuda\|xpu\|mps\|directml\|cpu` | force a device (CPU stays as a fallback) |
| `DJ_STEMS_BATCH=4` | force the number of segments per batch (lower it if the GPU is shared) |
| `DJ_STEMS_THREADS=8` | CPU threads (default: all cores) |

The same can be passed on the command line: `python -X utf8 code/app/separate_stems.py --device cpu --batch 2 "Track.mp3"`.

## Extract stems for a whole playlist

On the dashboard's **Playlists** tab, **Extract all stems** queues every track in the open playlist. It uses the
same `/api/stems` calls as the deck button, one track at a time, so a GPU is never shared between separations.
Tracks that already have stems are skipped, a track already being separated from a deck is waited for rather than
started twice, and the line above the list shows "Track 3 of 12 (device 45%)" plus how many were separated,
skipped or failed. **Stop stems** ends the queue after the current track (that track keeps running on the server).
The queue lives in the open browser tab and needs `dashboard_server.py`. The logic is `code/app/stem_queue.js`,
tested by `tests/stem_queue.test.js`.

## Tests

`python code/tests/test_separate_stems.py` checks, with a small random-weight model and no download,
that batched separation matches stock Demucs output and that out-of-memory retries work.
