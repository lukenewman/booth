// The local log (BOO-353): it can't pass 2 MB whatever is thrown at it, a loop can't
// push out its history, a failing disk can't hurt booth, and no name reaches the file.
// Everything is in a throwaway folder; every name is made up.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogFile } from '../src/lib/server/log/file';
import { createLog, describe } from '../src/lib/server/log/log';
import { createScrubber } from '../src/lib/server/log/scrub';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const eq = (got: unknown, want: unknown, m: string) => assert(got === want, got === want ? m : `${m}\n   got  ${JSON.stringify(got)}\n   want ${JSON.stringify(want)}`);
const dir = mkdtempSync(join(tmpdir(), 'booth-verify-log-'));
const size = (p: string) => (existsSync(p) ? statSync(p).size : 0);
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
let n = 0;
const place = () => { const path = join(dir, `l${++n}`, 'booth.log'); return { path, old: path.replace('.log', '.old.log') }; };

const scrub = createScrubber({ user: 'sam', app: '/Applications/booth.app/Contents/Resources/app/booth' });

{ // --- Size ---
	const { path, old } = place();
	const f = createLogFile({ path, maxBytes: 10_000 });
	let worst = 0;
	for (let i = 0; i < 2000; i++) { f.write(`line ${i} ${'é'.repeat(i % 300)}`); worst = Math.max(worst, size(path), size(old)); }
	assert(worst <= 10_000, `neither file ever passes its limit (${worst})`);
	assert(read(path).includes('line 1999'), 'the newest line is there');
	assert(size(old) > 5_000, 'the file before it is kept');
	f.write('x'.repeat(50_000));
	assert(size(path) <= 10_000 && size(old) <= 10_000, 'a line bigger than the whole file still fits the limit');

	writeFileSync(path, 'HEAD\n' + 'old line\n'.repeat(20_000) + 'TAIL\n');
	createLogFile({ path, maxBytes: 10_000 }).write('next');
	assert(size(path) <= 10_000 && size(old) <= 10_000, 'a file found oversized is cut down');
	assert((read(old) + read(path)).includes('TAIL') && read(path).endsWith('next\n'), 'keeping its newest end');
	truncateSync(path, 0); writeFileSync(path, ''); truncateSync(path, 3 * 1024 ** 3); // a sparse 3 GB
	const t = performance.now();
	createLogFile({ path, maxBytes: 10_000 }).write('after');
	assert(size(path) + size(old) <= 20_000 && performance.now() - t < 1000, 'even a 3 GB one, without reading it all');
}
{ // --- Another process rotates or removes it ---
	const { path, old } = place();
	const a = createLogFile({ path, maxBytes: 10_000 }), b = createLogFile({ path, maxBytes: 10_000 });
	for (let i = 0; i < 1000; i++) { a.write(`a${i} ${'x'.repeat(40)}`); b.write(`b${i} ${'x'.repeat(40)}`); }
	assert(size(path) <= 10_000 && size(old) <= 10_000, 'two writers stay inside the limit');
	rmSync(join(path, '..'), { recursive: true });
	a.write('back');
	eq(read(path), 'back\n', 'a deleted folder is made again');
}
{ // --- A failing disk ---
	const { path } = place();
	let now = 0;
	const f = createLogFile({ path, maxBytes: 10_000, now: () => now });
	f.write('one');
	chmodSync(path, 0o400);
	let threw = false;
	try { f.write('two'); } catch { threw = true; }
	assert(!threw, 'a write that fails is not an error for booth');
	chmodSync(path, 0o600);
	f.write('three');
	assert(!read(path).includes('three'), 'it waits before trying the disk again');
	now += 61_000;
	f.write('four');
	eq(read(path), 'one\nfour\n', 'and carries on once it can');
}
{ // --- Loops ---
	const lines: string[] = [];
	let now = Date.parse('2026-12-21T10:00:00Z');
	const log = createLog({ write: (l) => void lines.push(l), scrub: (s) => s, now: () => now });
	log.write('info', ['something useful']);
	for (let i = 0; i < 100_000; i++) log.write('error', [`[page] failed ${i} on 01JABCDEFGHJKMNPQRSTVWXYZ${i % 10}`]);
	assert(lines.length === 11, `a loop writes ten lines, not 100,000 (${lines.length})`);
	now += 11 * 60_000;
	log.flush();
	assert(lines.length === 12 && /99,?990 more/.test(lines[11]), `then how many more there were (${lines[11]})`);
	log.write('error', ['[page] failed 5 on 01JABCDEFGHJKMNPQRSTVWXYZ1']);
	assert(lines.length === 13, 'and it can be logged again');

	now += 11 * 60_000;
	lines.length = 0;
	const word = (i: number) => String.fromCharCode(97 + (i % 26), 97 + (Math.floor(i / 26) % 26), 97 + (Math.floor(i / 676) % 26));
	for (let i = 0; i < 17_000; i++) log.write('error', [`all different ${word(i)}`]);
	assert(lines.length <= 301, `all lines together are limited too (${lines.length})`);
	now += 11 * 60_000;
	log.flush();
	assert(lines.some((l) => /more lines? (was|were) left out/.test(l)), 'and what was left out is counted');

	lines.length = 0;
	log.write('error', ['y'.repeat(1_000_000)]);
	assert(Buffer.byteLength(lines[0]) <= 4200, `a giant line is cut (${lines[0].length})`);
	const loop: any = { a: 1 }; loop.self = loop;
	log.write('info', ['odd', loop, undefined, null, Symbol('s'), 10n, () => 1, { get boom() { throw new Error('x'); } }]);
	assert(lines.length === 2 && lines[1].includes('odd {a: 1'), 'odd values are logged without a throw');
	eq(createLog({ write: () => { throw new Error('disk'); }, scrub, now: () => now }).write('info', ['x']), undefined, 'a throwing file is swallowed');
}
{ // --- Entries ---
	const lines: string[] = [];
	const log = createLog({ write: (l) => void lines.push(l), scrub, now: () => Date.parse('2026-12-21T10:00:00Z') });
	log.write('warn', ['[drop] check failed:', new Error("ENOENT: no such file, open '/Users/sam/Music/Some Artist/A Song.mp3'")]);
	assert(lines[0].startsWith('2026-12-21T10:00:00.000Z warn  [drop] check failed: Error: ENOENT: no such file, open <mp3 path>'), `time, level, message (${lines[0].split('\n')[0]})`);
	assert(lines[0].split('\n').slice(1).every((l) => l.startsWith('    ')), 'a stack is indented under its line');
	eq(describe({ rowsIn: 12, state: 'done', title: 'A Song', at: '2026-12-21T10:00:00Z', failed: [{ path: '/x/A Song.mp3', error: "open '/x/A Song.mp3'" }], ok: true, none: null }, scrub),
		'{rowsIn: 12, state: done, title: <text>, at: 2026-12-21T10:00:00Z, failed: [{path: <text>, error: open <mp3 path>}], ok: true, none: null}', 'an object keeps numbers, dates and states, not text');
}
{ // --- Scrubbing ---
	const cases: [string, string, string][] = [
		["EPERM: not permitted, open '/Volumes/Sam's Disk/Don't Stop (feat. X).flac'", 'EPERM: not permitted, open <flac path>', 'a quoted path with apostrophes'],
		["rename '/Users/sam/A/one.mp3' -> '/Volumes/B/two.wav'", 'rename <wav path>', 'two quoted paths'],
		['[playCopy] /Users/sam/Music/Some Artist/A Song.m4a: Invalid data found when processing input', '[playCopy] <m4a path>: Invalid data found when processing input', 'a bare path with spaces'],
		['[library] filed into /Users/sam/Music/Some Folder; saved', '[library] filed into <path>', 'a path with no file type takes the rest of the line'],
		['~/Music/Some Artist', '<path>', 'a home path'],
		['at read (file:///Applications/booth.app/Contents/Resources/app/booth/build/server/chunks/queue-Ab1.js:12:34)', 'at read (build/server/chunks/queue-Ab1.js:12:34)', 'booth’s own code stays'],
		['at x (/Users/sam/other/thing.js:1:2)', 'at x (<js path>:1:2)', 'other code doesn’t'],
		['[ingest] unzip Some Artist - An Album.zip exited 3: bad', '[ingest] <zip file> exited 3: bad', 'a file name with no folder'],
		['[ingest] leftovers of ‘Don’t Stop’ couldn’t go to the Trash', '[ingest] leftovers of <name> couldn’t go to the Trash', 'curly quotes'],
		['a “Some Artist” and "Another One" b', 'a <name> and <name> b', 'other quotes'],
		["it couldn't be read and won't be", "it couldn't be read and won't be", 'apostrophes are not quotes'],
		["undefined is not an object (evaluating 'a.fileId')", "undefined is not an object (evaluating 'a.fileId')", 'code in a JavaScript error stays'],
		["Cannot read properties of undefined (reading 'length')", "Cannot read properties of undefined (reading 'length')", 'and here'],
		['fetch https://some-artist.bandcamp.com/album/a-song?x=1 failed', 'fetch bandcamp.com failed', 'a known site, not its subdomain'],
		['syncing with https://sams-booth.example.dev/x', 'syncing with <site>', 'an unknown site'],
		['http://127.0.0.1:4747/api/library?q=some+artist', '127.0.0.1', 'this Mac'],
		['[404] GET /api/library/releases/01J?q=some%20artist', '[404] GET /api/library/releases/01J', 'a route, without its question'],
		['copied /Users/sam/A/one.mp3 to /Volumes/Some Stick', 'copied <mp3 path> to <path>', 'two bare paths'],
		['One Song.mp3: Another Song.wav: bad', '<mp3 file>: <wav file>: bad', 'two bare file names'],
		['mail sam.smith+dj@example.com now', 'mail <email> now', 'an email'],
		['oauth_token=abcDEF123, Bearer qwe.rty', 'oauth_token=<key>, Bearer <key>', 'keys by what they’re called'],
		['key aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3h', 'key <key>', 'keys by their look'],
		['could not save the result for 01JABCDEFGHJKMNPQRSTVWXYZ1:', 'could not save the result for 01JABCDEFGHJKMNPQRSTVWXYZ1:', 'booth’s ids stay'],
		['\u001b[2m2:58 PM\u001b[22m \u001b[36m[vite]\u001b[39m reload', '2:58 PM [vite] reload', 'terminal colours go'],
		['Sam said sam', '<user> said <user>', 'the account’s name'],
		['12 of 3,400 done, 3/4 workers', '12 of 3,400 done, 3/4 workers', 'plain progress is untouched'],
		["open '/Users/sam/Musique/E\u0301toile/Ça va.aiff'", 'open <aiff path>', 'accents, however they’re written'],
	];
	for (const [from, to, why] of cases) {
		eq(scrub(from), to, why);
		eq(scrub(scrub(from)), scrub(from), `  … and scrubbing twice changes nothing more`);
	}
	const t = performance.now();
	for (const s of ["'/".repeat(2000), '/Users/'.repeat(600), 'a.mp3 '.repeat(700), '“'.repeat(4000), 'x'.repeat(4096), ': '.repeat(2000) + '.mp3']) scrub(s);
	assert(performance.now() - t < 500, `a nasty line is quick (${Math.round(performance.now() - t)} ms)`);
}
rmSync(dir, { recursive: true, force: true });
if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('log: all ok');
