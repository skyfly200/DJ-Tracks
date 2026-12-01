"""Checks for separate_stems.py that need no model download (random-weight htdemucs).

Run:  python code/tests/test_separate_stems.py   (or  python -m pytest code/tests)
"""
import os, sys
import torch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'app'))
import separate_stems as ss
from demucs.htdemucs import HTDemucs
from demucs.apply import apply_model


class NullProgress:
    def update(self, **kw):
        pass


def small_model():
    torch.manual_seed(0)
    m = HTDemucs(sources=['drums', 'bass', 'other', 'vocals'], channels=16, depth=4,
                 t_layers=1, segment=2, samplerate=8000)
    return m.eval()


def test_matches_stock_demucs_and_batch_invariant():
    model = small_model()
    torch.manual_seed(1)
    mix = torch.randn(2, int(8000 * 9.3))      # not a whole number of segments
    ref = apply_model(model, mix[None], shifts=0, split=True, overlap=ss.OVERLAP)[0]
    for batch in (1, 3, 16):
        got = ss.separate_tensor(model, mix, torch.device('cpu'), 'cpu', batch, NullProgress())
        assert got.shape == ref.shape
        assert torch.allclose(got, ref, atol=1e-4), (batch, (got - ref).abs().max())


def test_out_of_memory_halves_batch():
    model = small_model()
    real_forward, calls = model.forward, []

    def flaky(x):
        calls.append(x.shape[0])
        if x.shape[0] > 2:
            raise RuntimeError('CUDA out of memory. Tried to allocate 2.00 GiB')
        return real_forward(x)

    model.forward = flaky
    mix = torch.randn(2, 8000 * 6)
    ss.separate_tensor(model, mix, torch.device('cpu'), 'cpu', 8, NullProgress())
    assert calls == [4, 4, 2, 2]     # 4 segments: batch 8 -> 4 -> 2, then two passes of 2


def test_cpu_always_last_resort():
    devs = ss.pick_devices()
    assert devs[-1][0] == 'cpu'
    assert ss.pick_devices('cpu')[0][0] == 'cpu'


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn(); print('ok', name)
