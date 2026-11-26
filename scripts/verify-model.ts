// The beat model is downloaded once, checked by hash, and never left half-written.
import { mkdtempSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { ensureModelFrom } from '../src/lib/server/analysis/model';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const body = new Uint8Array(200_000).map((_, i) => i % 251);
const sha = createHash('sha256').update(body).digest('hex');
let hits = 0;
const server = Bun.serve({
	port: 5198,
	fetch(req) {
		hits++;
		const p = new URL(req.url).pathname;
		if (p === '/good') return new Response(body);
		if (p === '/bad') return new Response(body.slice(1));
		return new Response('no', { status: 404 });
	},
});
const name = 'model.onnx';
const dir = mkdtempSync(join(tmpdir(), 'booth-model-'));
let seen = 0;
const got = await ensureModelFrom('http://localhost:5198/good', sha, join(dir, name), (bytes) => (seen = bytes));
assert(existsSync(got) && got === join(dir, name), 'downloaded and checked');
assert(seen === body.length, 'progress reports the bytes received');
await ensureModelFrom('http://localhost:5198/good', sha, join(dir, name));
assert(hits === 1, 'second call does not download');

const dir2 = mkdtempSync(join(tmpdir(), 'booth-model-'));
let threw = false;
try { await ensureModelFrom('http://localhost:5198/bad', sha, join(dir2, name)); } catch { threw = true; }
assert(threw && readdirSync(dir2).length === 0, 'wrong bytes throw and leave nothing');
threw = false;
try { await ensureModelFrom('http://localhost:5198/missing', sha, join(dir2, name)); } catch { threw = true; }
assert(threw && readdirSync(dir2).length === 0, '404 throws and leaves nothing');

// A corrupt file already in place is replaced, not trusted.
const dir3 = mkdtempSync(join(tmpdir(), 'booth-model-'));
writeFileSync(join(dir3, name), 'truncated');
const before = hits;
await ensureModelFrom('http://localhost:5198/good', sha, join(dir3, name));
assert(hits === before + 1, 'a file with the wrong hash is downloaded again');
server.stop();
if (failures) process.exit(1);
