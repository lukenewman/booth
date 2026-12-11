/**
 * Does the TypeScript key detector (src/lib/server/analysis/key.ts) match the
 * Python it was ported from (feat2.py + fitted_profile.json)? BOO-143.
 *
 *   bun scripts/key/port-check.ts SAMPLE.json F2.jsonl MAIN.jsonl [--n N] [--jobs J]
 *
 * SAMPLE.json is truth.py's sample (id, path), F2.jsonl feat2.py's features for
 * it, MAIN.jsonl predict.py's output (booth_fit: the Python's key). Decodes like
 * run.py (first 600 s, mono, 22050 Hz) and reports feature differences and key
 * agreement. Reads files only; touches no database.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { analyzeKey, chroma12, keyFeatures, detectKey, KEY_RATE } from '../../src/lib/server/analysis/key';
import { keyName } from '../../src/lib/musicalKey';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { n: { type: 'string' }, jobs: { type: 'string', default: '6' } } });
const [samplePath, f2Path, mainPath] = positionals;
if (!mainPath) throw new Error('usage: port-check.ts SAMPLE.json F2.jsonl MAIN.jsonl [--n N] [--jobs J]');

const lines = (p: string) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
let sample = JSON.parse(readFileSync(samplePath, 'utf8')) as { id: string; path: string }[];
if (values.n) sample = sample.slice(0, Number(values.n));
const py = new Map<string, { h_wide: number[]; h_low: number[] }>(lines(f2Path).filter((r) => !r.error).map((r) => [r.id, r.feat]));
const pyKey = new Map<string, string>(lines(mainPath).map((r) => [r.id, r.booth_fit]));

async function decode(path: string): Promise<Float32Array> {
	const p = Bun.spawn(['ffmpeg', '-v', 'quiet', '-i', path, '-t', '600', '-ac', '1', '-ar', String(KEY_RATE), '-f', 'f32le', '-'], { stdout: 'pipe' });
	const raw = new Uint8Array(await new Response(p.stdout).arrayBuffer());
	if ((await p.exited) !== 0) throw new Error('ffmpeg failed');
	return new Float32Array(raw.buffer, raw.byteOffset, (raw.byteLength - (raw.byteLength % 4)) / 4);
}

let same = 0, differ = 0, skipped = 0, worstFeat = 0, worstVec = 0;
const diffs: string[] = [];
let next = 0;
async function worker() {
	while (next < sample.length) {
		const s = sample[next++];
		const want = py.get(s.id), wantKey = pyKey.get(s.id);
		if (!want || !wantKey) { skipped++; continue; }
		const samples = await decode(s.path);
		const f = keyFeatures(samples);
		const got = analyzeKey(samples);
		if (!f || !got) { skipped++; continue; }
		for (let k = 0; k < 36; k++) worstFeat = Math.max(worstFeat, Math.abs(f.wide[k] - want.h_wide[k]), Math.abs(f.low[k] - want.h_low[k]));
		// the 12-bin vector the Python scored, from its own (6-decimal) features
		const pv = chroma12(want.h_low).map((x, i) => x + chroma12(want.h_wide)[i]);
		const tv = chroma12(f.low).map((x, i) => x + chroma12(f.wide)[i]);
		for (let i = 0; i < 12; i++) worstVec = Math.max(worstVec, Math.abs(pv[i] - tv[i]));
		if (got.key === wantKey) same++;
		else {
			differ++;
			const fromPy = detectKey(pv)!;
			diffs.push(`${s.id}: python ${wantKey}, ts ${got.key} (r ${got.confidence}); ts profile on python features → ${keyName(fromPy.key)} (r ${fromPy.r.toFixed(4)})`);
		}
	}
}
const t0 = performance.now();
await Promise.all(Array.from({ length: Number(values.jobs) }, worker));
console.log(`${same} same key, ${differ} different, ${skipped} skipped; ${((performance.now() - t0) / 1000).toFixed(0)} s`);
console.log(`largest feature difference ${worstFeat.toExponential(2)}, largest 12-bin difference ${worstVec.toExponential(2)}`);
for (const d of diffs) console.log('  ' + d);
