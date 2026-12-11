"""Peak-based harmonic pitch-class profile, written from the published method
(Gomez 2006): spectral peaks -> 36-bin pitch classes with a cosine window,
each peak also credited to the fundamentals it may be a harmonic of.
Kept to FFT + loops so a TypeScript port is direct.

venv/bin/python feat2.py SAMPLE.json OUT.jsonl [--skip N] [--n N] [--jobs J]
"""
import argparse, json, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from run import decode, SR

N, HOP = 4096, 2048
BINS = 36
HARM = 4          # harmonics considered per peak
DECAY = 0.6       # weight of the h-th harmonic: DECAY**(h-1)
WIN = 4 / 3       # cosine window width in semitones


def hpcp_frames(y, lo, hi, max_peaks=60):
    win = np.blackman(N).astype(np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(y, N)[::HOP] * win
    mag = np.abs(np.fft.rfft(frames, axis=1))
    out = np.zeros((len(frames), BINS))
    binhz = SR / N
    for t, m in enumerate(mag):
        if m.max() < 1e-4:
            continue
        db = 20 * np.log10(m + 1e-12)
        # local maxima within 60 dB of the frame's top
        pk = np.where((m[1:-1] > m[:-2]) & (m[1:-1] >= m[2:]) & (db[1:-1] > db.max() - 60))[0] + 1
        if not len(pk):
            continue
        # parabolic interpolation in dB
        a, b, c = db[pk - 1], db[pk], db[pk + 1]
        d = 0.5 * (a - c) / (a - 2 * b + c + 1e-12)
        f = (pk + d) * binhz
        amp = 10 ** ((b - 0.25 * (a - c) * d) / 20)
        keep = (f >= lo) & (f <= hi)
        f, amp = f[keep], amp[keep]
        if len(f) > max_peaks:
            o = np.argsort(amp)[-max_peaks:]
            f, amp = f[o], amp[o]
        for h in range(1, HARM + 1):
            f0 = f / h
            ok = f0 >= 30
            if not ok.any():
                continue
            pos = (12 * np.log2(f0[ok] / 440) * 3) % BINS  # continuous bin, A = 0
            w = amp[ok] ** 2 * DECAY ** (h - 1)
            for k in range(BINS):
                dist = np.abs(((pos - k + BINS / 2) % BINS) - BINS / 2) / 3  # semitones
                inwin = dist < WIN / 2
                out[t, k] += np.sum(w[inwin] * np.cos(np.pi * dist[inwin] / WIN) ** 2)
        mx = out[t].max()
        if mx > 0:
            out[t] /= mx
    # rotate so bin 0 is C (A is bin 0 above; C is 3 semitones up = 9 bins)
    return np.roll(out, -9, axis=1)


def one(x):
    try:
        y = decode(x['path'])
        res = {'id': x['id'], 'rb': x['rb'], 'feat': {}}
        for band, lo, hi in (('h_wide', 100, 5000), ('h_low', 40, 3500)):
            fr = hpcp_frames(y, lo, hi)
            res['feat'][band] = fr.mean(0).round(6).tolist()
        return res
    except Exception as e:
        return {'id': x['id'], 'rb': x['rb'], 'error': repr(e)[:200]}


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('sample'); ap.add_argument('out')
    ap.add_argument('--n', type=int, default=0); ap.add_argument('--skip', type=int, default=0)
    ap.add_argument('--jobs', type=int, default=4)
    a = ap.parse_args()
    xs = json.load(open(a.sample))[a.skip:]
    if a.n: xs = xs[:a.n]
    with open(a.out, 'w') as f, ProcessPoolExecutor(a.jobs) as ex:
        for i, r in enumerate(ex.map(one, xs)):
            f.write(json.dumps(r) + '\n'); f.flush()
            if i % 50 == 0: print(i, r.get('error', ''), file=sys.stderr)
