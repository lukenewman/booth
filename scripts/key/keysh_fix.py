"""Run keysh on rows it failed on (m4a), via a temporary WAV. Rewrites main.jsonl in place."""
import json, subprocess, tempfile, os, keysh
paths = {x['id']: x['path'] for x in json.load(open('sample.json'))}
rows = [json.loads(l) for l in open('main.jsonl')]
for r in rows:
    if 'keysh_err' in r and 'error' not in r:
        with tempfile.NamedTemporaryFile(suffix='.wav') as t:
            subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-i', paths[r['id']], t.name], check=True)
            k = keysh.analyze(t.name); r['keysh'], r['keysh_conf'] = k.key, k.confidence; r.pop('keysh_err')
open('main.jsonl', 'w').write(''.join(json.dumps(r) + '\n' for r in rows))
