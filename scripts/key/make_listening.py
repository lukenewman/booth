"""Blind listening for key disagreements (BOO-143). For each track where a
detector and rekordbox disagree, renders a 25 s clip twice, each with a quiet
drone of one candidate's tonic chord under it, labelled A/B at random, plus a
page to pick which drone sounds like home, the 1 (or neither / both). Related keys
share most notes, so both drones often fit; the question is which is the tonic.

    venv/bin/python make_listening.py main.jsonl OUTDIR --other keysh [--n 16]

Answer key in OUTDIR/key.json; the page never reads it.
"""
import argparse, html, json, os, random, subprocess
import numpy as np
from keys import parse, name, relation

SR = 44100


def drone(key, n):
    pc, mode = key
    root = 110 * 2 ** (((pc - 9) % 12) / 12)  # A2..G#3
    third = 3 if mode == 'min' else 4
    t = np.arange(n) / SR
    y = np.zeros(n, np.float32)
    for semi, amp in ((0, 1), (third, .6), (7, .7), (12, .5)):
        f = root * 2 ** (semi / 12)
        y += amp * (np.sin(2 * np.pi * f * t) + .3 * np.sin(4 * np.pi * f * t))
    env = np.minimum(1, np.minimum(t / 1.5, (t[-1] - t) / 1.5))
    return (y * env / 3).astype(np.float32)


def render(path, start, secs, key, out):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(start), '-t', str(secs), '-i', path,
                          '-ac', '2', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    y = np.frombuffer(raw, np.float32).reshape(-1, 2).copy() * .75
    d = drone(key, len(y)) * .22
    y += d[:, None]
    np.clip(y, -1, 1, out=y)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                    '-b:a', '192k', out], input=y.tobytes(), check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('main'); ap.add_argument('out'); ap.add_argument('--other', default='keysh')
    ap.add_argument('--n', type=int, default=16); ap.add_argument('--seed', type=int, default=143)
    ap.add_argument('--exclude', default='', help='key.json of an earlier round: skip its tracks')
    a = ap.parse_args()
    paths = {x['id']: (x['path'], f"{x['artist']} — {x['title']}") for x in json.load(open('sample.json'))}
    rows = [json.loads(l) for l in open(a.main)]
    norm = lambda s: parse(s.replace(' minor', 'm').replace(' major', ''))
    cands = []
    for r in rows:
        if 'error' in r or a.other not in r: continue
        rb, ot = parse(r['rb']), norm(r[a.other])
        if rb != ot: cands.append((r, rb, ot, relation(ot, rb)))
    if a.exclude:
        done = {v['id'] for v in json.load(open(a.exclude)).values()}
        cands = [c for c in cands if c[0]['id'] not in done]
    rng = random.Random(a.seed); rng.shuffle(cands)
    # spread across kinds of disagreement
    picked, per = [], {}
    for c in cands:
        if per.get(c[3], 0) < a.n // 4 + 1 and len(picked) < a.n:
            picked.append(c); per[c[3]] = per.get(c[3], 0) + 1
    os.makedirs(a.out, exist_ok=True)
    key, items = {}, []
    flips = [i % 2 == 1 for i in range(len(picked))]; rng.shuffle(flips)
    for i, (r, rb, ot, rel) in enumerate(picked):
        path, label = paths[r['id']]
        dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                                   capture_output=True, text=True).stdout.strip() or 240)
        start = max(0, dur * .4)
        # Balanced, not shuffled: a listener leans towards one position, so each side
        # must be A exactly half the time (round 1 put Booth on A 10 of 16 times).
        sides = [('rekordbox', rb), (a.other, ot)]
        if flips[i]: sides.reverse()
        for s, (who, k) in zip('AB', sides):
            render(path, start, 25, k, os.path.join(a.out, f'{i:02d}{s}.mp3'))
        key[i] = {'id': r['id'], 'label': label, 'relation': rel, 'A': [sides[0][0], name(sides[0][1])],
                  'B': [sides[1][0], name(sides[1][1])]}
        items.append((i, label))
    json.dump(key, open(os.path.join(a.out, 'key.json'), 'w'), indent=1)
    rowsh = ''.join(f"""<tr><td>{i}</td><td>{html.escape(l)}</td>
<td><audio controls preload=none src="{i:02d}A.mp3"></audio></td><td><audio controls preload=none src="{i:02d}B.mp3"></audio></td>
<td>{''.join(f'<label><input type=radio name=q{i} value={v}>{v}</label> ' for v in ('A', 'B', 'both', 'neither'))}</td></tr>"""
                    for i, l in items)
    open(os.path.join(a.out, 'index.html'), 'w').write(f"""<!doctype html><meta charset=utf-8><title>Key listening</title>
<style>body{{font:14px system-ui;background:#111;color:#ddd}}td{{padding:6px}}audio{{height:28px}}</style>
<p>Each clip has a quiet chord drone under it. Related keys share most of their notes, so both drones may fit; pick the one that sounds like home (the 1). <b>both</b>: you can't tell which is home. <b>neither</b>: neither sounds like home.</p>
<table>{rowsh}</table><button onclick="document.getElementById('o').textContent=JSON.stringify(Object.fromEntries([...document.querySelectorAll('input:checked')].map(e=>[e.name.slice(1),e.value])))">Show answers</button><pre id=o></pre>""")
    print(f'{len(items)} pairs in {a.out}', {k: v for k, v in per.items()})


if __name__ == '__main__':
    main()
