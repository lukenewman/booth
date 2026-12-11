"""Score Booth's detector (library-fitted and textbook profiles) plus references on an outside labelled set.
venv/bin/python outside.py LABELS.json F2.jsonl [MAIN.jsonl]"""
import json, sys
from collections import Counter, defaultdict
import numpy as np
args = sys.argv[1:]
exec(open('score.py').read().split("import argparse")[0])
lab = {x['id']: x for x in json.load(open(args[0]))}
f2 = {r['id']: r for r in map(json.loads, open(args[1])) if 'error' not in r}
ref = {r['id']: r for r in map(json.loads, open(args[2])) if 'error' not in r} if len(args) > 2 else {}
fp = json.load(open('fitted_profile.json')); FIT = (np.array(fp['maj']), np.array(fp['min']))
spec = [('h_low', 1), ('h_wide', 1)]
res = defaultdict(list); bygenre = defaultdict(lambda: defaultdict(list))
norm = lambda s: parse(s.replace(' minor', 'm').replace(' major', ''))
for i, r in f2.items():
    t = parse(lab[i]['rb']); g = lab[i].get('genre', 'all'); v = vec(r['feat'], spec)
    guesses = {'booth fitted': detect(v, FIT), 'booth textbook': detect(v, KK)}
    if i in ref:
        for k in ('ess_edma', 'ess_shaath', 'ess_krumhansl', 'keysh'):
            if k in ref[i]: guesses[k] = norm(ref[i][k])
    for k, gss in guesses.items():
        rel = relation(gss, t); res[k].append(rel); bygenre[k][g].append(rel)
for k, rels in res.items(): report(k, rels)
if len({x.get('genre') for x in lab.values()}) > 1:
    print('\nmirex by genre:        ' + ' '.join(f'{g[:7]:>7s}' for g in sorted(bygenre['booth fitted'])))
    for k in res:
        print(f'{k:22s} ' + ' '.join(f"{sum(WEIGHT[x] for x in bygenre[k][g]) / len(bygenre[k][g]):7.2f}" for g in sorted(bygenre[k])))
