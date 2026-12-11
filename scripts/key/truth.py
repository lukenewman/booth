"""Ground truth for key detection (BOO-143): every library file with a rekordbox key.

    python3 truth.py BOOTH_DB_COPY OUTDIR [--sample 400]

Take the copy with `sqlite3 ~/.booth/booth.db ".backup COPY"`, never the live file.
Writes OUTDIR/pool.json (all, shuffled with a fixed seed) and OUTDIR/sample.json
(the first --sample of them). The rest of pool.json is the training set for a
fitted profile (feat2.py --skip N).

Exploration tooling, not part of the app. Pipeline:
  truth.py -> run.py (essentia + keysh references, plain chroma) and feat2.py
  (Booth's pitch-class profile) -> score.py / predict.py (fits fitted_profile.json)
  -> outside.py (GTZAN, GiantSteps+) -> make_listening.py (blind A/B with drones).
The Python env needs numpy, librosa, essentia and keysh.
"""
import argparse, json, os, random, sqlite3

ap = argparse.ArgumentParser()
ap.add_argument('db'); ap.add_argument('out'); ap.add_argument('--sample', type=int, default=400)
a = ap.parse_args()
db = sqlite3.connect(f'file:{a.db}?mode=ro', uri=True)
rows = db.execute("""
  SELECT t.id, a.name, t.title, json_extract(f.value, '$'), mk.key_value
    FROM source_facets f
    JOIN track t ON t.id = f.entity_id
    JOIN artist a ON a.id = t.artist_id
    JOIN match_key mk ON mk.entity_kind = 'track' AND mk.entity_id = t.id AND mk.key_type = 'file_path'
   WHERE f.entity_kind = 'track' AND f.source = 'rekordbox' AND f.key = 'key'""").fetchall()
pool = [dict(id=i, artist=ar, title=ti, rb=k, path=p) for i, ar, ti, k, p in rows if os.path.exists(p)]
random.seed(143); random.shuffle(pool)
os.makedirs(a.out, exist_ok=True)
json.dump(pool, open(os.path.join(a.out, 'pool.json'), 'w'))
json.dump(pool[:a.sample], open(os.path.join(a.out, 'sample.json'), 'w'))
print(f'{len(pool)} files with a rekordbox key; sample of {min(a.sample, len(pool))}')
