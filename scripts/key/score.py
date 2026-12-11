"""Score detectors against rekordbox. python3 score.py main.jsonl [train.jsonl]"""
import json, sys
from collections import Counter
import numpy as np
from keys import parse, relation, WEIGHT, name

KK = (np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]),
      np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]))
TEMP = (np.array([.748, .060, .488, .082, .670, .460, .096, .715, .104, .366, .057, .400]),
        np.array([.712, .084, .474, .618, .049, .460, .105, .747, .404, .067, .133, .330]))


def chroma12(c36):
    c = np.array(c36).reshape(12, 3)
    off = int(np.argmax(c.sum(0)))  # tuning: which third-of-a-semitone carries the energy
    # centre on the tuned bin, add neighbours
    flat = np.array(c36)
    idx = np.arange(12) * 3 + (0, 1, -1)[off]  # bin 2 is a third of a semitone flat of the next note
    v = flat[idx] + 0.5 * (flat[(idx - 1) % 36] + flat[(idx + 1) % 36])
    return v / v.sum()


def vec(feat, spec):
    return sum(w * chroma12(feat[b]) for b, w in spec)


def detect(v, prof):
    best, bk = -2, None
    for mode, p in (('maj', prof[0]), ('min', prof[1])):
        for t in range(12):
            r = np.corrcoef(v, np.roll(p, t))[0, 1]
            if r > best: best, bk = r, (t, mode)
    return bk


def learn(rows, spec):
    acc = {'maj': np.zeros(12), 'min': np.zeros(12)}
    n = Counter()
    for r in rows:
        k = parse(r['rb']); v = vec(r['feat'], spec)
        acc[k[1]] += np.roll(v, -k[0]); n[k[1]] += 1
    return (acc['maj'] / n['maj'], acc['min'] / n['min'])


def report(label, rels, extra=''):
    c = Counter(rels); n = len(rels)
    w = sum(WEIGHT[k] * v for k, v in c.items()) / n
    print(f"{label:34s} n={n:3d} exact {c['exact']/n:5.0%}  fifth {c['fifth']/n:4.0%}  rel {c['relative']/n:4.0%}  "
          f"par {c['parallel']/n:4.0%}  other {c['other']/n:4.0%}  mirex {w:.3f} {extra}")


import argparse
ap = argparse.ArgumentParser(); ap.add_argument('main'); ap.add_argument('--feat', nargs='*', default=[])
ap.add_argument('--train', nargs='*', default=[]); A = ap.parse_args()


def load(files):
    by = {}
    for fn in files:
        for l in open(fn):
            r = json.loads(l)
            if 'error' in r: continue
            if r['id'] in by: by[r['id']]['feat'].update(r['feat'])
            else: by[r['id']] = r
    return by


main = load([A.main]); extra = load(A.feat)
for i, r in extra.items():
    if i in main: main[i]['feat'].update(r['feat'])
rows = list(main.values())
train = list(load(A.train).values())
truth = {r['id']: parse(r['rb']) for r in rows}

for k in ('ess_edma', 'ess_bgate', 'ess_krumhansl', 'ess_temperley', 'ess_shaath', 'keysh'):
    have = [r for r in rows if k in r]
    if have:
        report(k, [relation(parse(r[k].replace(' minor', 'm').replace(' major', '')), truth[r['id']]) for r in have])

SPECS = {
    'wide_log': [('wide_log', 1)], 'wide_lin': [('wide_lin', 1)],
    'mid_log': [('mid_log', 1)], 'bass_log': [('bass_log', 1)],
    'bass+mid_log': [('bass_log', 1), ('mid_log', 1)],
    'bass+mid_lin': [('bass_lin', 1), ('mid_lin', 1)],
    'hpcp_wide': [('h_wide', 1)], 'hpcp_low': [('h_low', 1)],
}
for sname, spec in SPECS.items():
    rows_ = rows
    rows = [r for r in rows_ if all(b in r['feat'] for b, _ in spec)]
    tr = [r for r in train if all(b in r['feat'] for b, _ in spec)]
    if not rows: rows = rows_; continue
    for pname, prof in (('kk', KK), ('temperley', TEMP)):
        report(f'booth {sname} {pname}', [relation(detect(vec(r['feat'], spec), prof), truth[r['id']]) for r in rows])
    if len(tr) > 100:
        prof = learn(tr, spec)
        report(f'booth {sname} learned', [relation(detect(vec(r['feat'], spec), prof), truth[r['id']]) for r in rows])
        if sname == 'bass+mid_log':
            np.set_printoptions(precision=3, suppress=True)
            print('  learned maj', prof[0] / prof[0].max()); print('  learned min', prof[1] / prof[1].max())
    rows = rows_
