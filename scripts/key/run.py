"""Run key detectors over sample tracks. One JSON line per track in OUT.

venv/bin/python run.py SAMPLE.json OUT.jsonl [--n N] [--jobs J] [--only feat]
"""
import argparse, json, os, subprocess, sys, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np

SR = 22050
MAX_S = 600


def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', path, '-t', str(MAX_S), '-ac', '1', '-ar', str(SR),
                          '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


def features(y):
    """Portable chroma: STFT (4096, hop 2048), log-magnitude, per-band 36-bin pitch-class sums.
    Everything here is a plain FFT and a lookup, so a TypeScript port is mechanical."""
    n, hop = 8192, 4096
    win = np.hanning(n).astype(np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(y, n)[::hop] * win
    mag = np.abs(np.fft.rfft(frames, axis=1)).astype(np.float32)  # [T, n/2+1]
    freqs = np.fft.rfftfreq(n, 1 / SR)
    out = {}
    for band, lo, hi in (('bass', 40, 250), ('mid', 250, 2000), ('wide', 55, 3500)):
        sel = (freqs >= lo) & (freqs < hi)
        f = freqs[sel]
        midi = 69 + 12 * np.log2(f / 440)
        b36 = np.round(midi * 3).astype(int) % 36
        m = mag[:, sel]
        for comp, x in (('lin', m), ('log', np.log1p(100 * m / (m.max() + 1e-9)))):
            c = np.zeros((x.shape[0], 36), np.float32)
            np.add.at(c.T, b36, x.T)
            # per-frame normalisation, then mean over frames (loud bits don't dominate)
            c = c / (c.sum(1, keepdims=True) + 1e-9)
            out[f'{band}_{comp}'] = c.mean(0).round(6).tolist()
    return out


def run_essentia(y):
    import essentia.standard as es
    res = {}
    for prof in ('edma', 'bgate', 'krumhansl', 'temperley', 'shaath'):
        k, sc, s = es.KeyExtractor(profileType=prof, sampleRate=SR)(y)
        res[f'ess_{prof}'] = f"{k}{'m' if sc == 'minor' else ''}"
    return res


def run_keysh(path):
    import keysh
    r = keysh.analyze(path) if hasattr(keysh, 'analyze') else keysh.Keysh()(path)
    return {'keysh': r.key, 'keysh_conf': r.confidence}


def one(args):
    x, only = args
    t = time.time()
    try:
        y = decode(x['path'])
        out = {'id': x['id'], 'rb': x['rb']}
        out['feat'] = features(y)
        if only != 'feat':
            out.update(run_essentia(y))
            try:
                out.update(run_keysh(x['path']))
            except Exception as e:
                out['keysh_err'] = repr(e)[:200]
        out['seconds'] = round(time.time() - t, 2)
        return out
    except Exception as e:
        return {'id': x['id'], 'rb': x['rb'], 'error': repr(e)[:200]}


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('sample'); ap.add_argument('out')
    ap.add_argument('--n', type=int, default=0); ap.add_argument('--skip', type=int, default=0)
    ap.add_argument('--jobs', type=int, default=6); ap.add_argument('--only', default='')
    a = ap.parse_args()
    xs = json.load(open(a.sample))[a.skip:]
    if a.n: xs = xs[:a.n]
    with open(a.out, 'w') as f, ProcessPoolExecutor(a.jobs) as ex:
        for i, r in enumerate(ex.map(one, [(x, a.only) for x in xs])):
            f.write(json.dumps(r) + '\n'); f.flush()
            if i % 50 == 0: print(i, r.get('seconds'), r.get('error', ''), file=sys.stderr)
