"""Add Booth's predictions (fitted + textbook) to main.jsonl as booth_fit / booth_kk; save the fitted profile."""
import json, sys
sys.argv = ['x', 'main.jsonl']
src = open('score.py').read().split("rows = [json.loads")[0].split("import argparse")[0]
exec(src)
def loadf(fn): return {r['id']: r for r in map(json.loads, open(fn)) if 'error' not in r}
f2, tr = loadf('f2.jsonl'), list(loadf('f2train.jsonl').values())
spec = [('h_low', 1), ('h_wide', 1)]
fit = learn(tr, spec)
json.dump({'maj': list(fit[0]), 'min': list(fit[1])}, open('fitted_profile.json', 'w'))
rows = [json.loads(l) for l in open('main.jsonl')]
for r in rows:
    v = vec(f2[r['id']]['feat'], spec)
    r['booth_fit'] = name(detect(v, fit)); r['booth_kk'] = name(detect(v, KK))
open('main.jsonl', 'w').write(''.join(json.dumps(r) + '\n' for r in rows))
