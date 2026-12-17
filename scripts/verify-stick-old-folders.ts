// The songs in old playlist folders on a stick: which can move into place
// because the library has the very same audio, and which are safe to clear.
// A matching name or size is never enough. Needs ffmpeg.
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { clearOldFolders, findReusable, moveIntoPlace, type OldSong } from '../src/lib/server/stick/oldFolders';
import type { PlannedTrack } from '../src/lib/server/stick/plan';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const dir = mkdtempSync(join(tmpdir(), 'booth-old-'));
const ff = (...args: string[]) => {
	const r = Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', ...args]);
	if (r.exitCode !== 0) throw new Error(r.stderr.toString());
};
const lib = join(dir, 'lib');
mkdirSync(lib);
const tone = (path: string, hz: number) => {
	mkdirSync(dirname(path), { recursive: true });
	ff('-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=2`, path);
};
/** The same audio under other tags, as a copy from an older export would be. */
const retag = (from: string, to: string) => {
	mkdirSync(dirname(to), { recursive: true });
	ff('-i', from, '-c', 'copy', '-metadata', 'title=An older title', '-metadata', 'comment=elsewhere', to);
};
const copy = (from: string, to: string) => {
	mkdirSync(dirname(to), { recursive: true });
	copyFileSync(from, to);
};

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const L = (name: string) => join(lib, name);
const addFile = async (id: string, path: string, fingerprint: string | null = null) => {
	const s = existsSync(path) ? statSync(path) : null;
	db.prepare(`INSERT INTO audio_file (id, path, fingerprint, size, mtime_ms) VALUES (?, ?, ?, ?, ?)`).run(id, path, fingerprint, s?.size ?? null, s ? Math.floor(s.mtimeMs) : null);
};
for (const [i, n] of ['alpha.mp3', 'beta.mp3', 'gamma.mp3', 'delta.flac', 'spare.mp3', 'gone.mp3'].entries()) tone(L(n), 300 + 90 * i);
for (const n of ['alpha', 'gamma', 'spare', 'gone']) await addFile(`f-${n}`, L(`${n}.mp3`), await audioFingerprint(L(`${n}.mp3`)));
await addFile('f-beta', L('beta.mp3')); // never fingerprinted
await addFile('f-delta', L('delta.flac'), await audioFingerprint(L('delta.flac')));

const plan = (fileId: string, path: string, usbPath: string, convert: 'aiff' | 'mp3' | null = null): PlannedTrack => ({
	fileId, usbPath, convert, stickTrackId: 1, analysisKey: 'none', bytes: 1,
	desired: { trackId: `t-${fileId}`, fileId, path, title: fileId, artist: 'Synth', album: null, year: null, genre: null, durationMs: 2000, trackNumber: null },
});
const listing = (root: string) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
	.map((e) => join(e.parentPath, e.name)).map((p) => `${p.slice(root.length + 1)} ${statSync(p).size} ${statSync(p).mtimeMs}`).sort();
const at = (name: string) => `/Contents/Synth/Tones/${name}`;

// 1. What can move.
{
	const root = join(dir, 'reuse');
	retag(L('alpha.mp3'), join(root, 'House/01 Another name.mp3'));
	retag(L('beta.mp3'), join(root, 'House/beta.mp3'));
	tone(join(root, 'House/gamma.mp3'), 2000); // the library's name, other audio
	copy(L('delta.flac'), join(root, 'House/delta.flac'));
	ff('-i', L('spare.mp3'), '-c', 'copy', '-f', 'mp3', join(root, 'House/spare.bin'));
	Bun.spawnSync(['mv', join(root, 'House/spare.bin'), join(root, 'House/spare.aac')]); // same audio, another extension
	writeFileSync(join(root, 'House/._beta.mp3'), 'companion');
	writeFileSync(join(root, 'House/broken.mp3'), 'not audio');
	copy(L('gone.mp3'), join(root, at('gone.mp3'))); // moved by a sync that was cut short
	const before = listing(root);
	const seen: string[] = [];
	const r = await findReusable(db, root, ['House'], [
		plan('f-alpha', L('alpha.mp3'), at('alpha.mp3')), plan('f-beta', L('beta.mp3'), at('beta.mp3')), plan('f-gamma', L('gamma.mp3'), at('gamma.mp3')),
		plan('f-delta', L('delta.flac'), at('delta.aif'), 'aiff'), plan('f-spare', L('spare.mp3'), at('spare.mp3')), plan('f-gone', L('gone.mp3'), at('gone.mp3')),
	], { onProgress: (d, t) => seen.push(`${d}/${t}`) });
	assert(r.moves.get('f-alpha') === 'House/01 Another name.mp3', 'the same audio renamed and retagged can move');
	assert(r.moves.get('f-beta') === 'House/beta.mp3', 'a library file never fingerprinted still matches');
	assert(!r.moves.has('f-gamma'), 'the same name with other audio never moves');
	assert(!r.moves.has('f-delta'), 'a song that needs converting never moves');
	assert(!r.moves.has('f-spare'), 'nor one with another extension');
	assert(r.moves.get('f-gone') === at('gone.mp3') && r.moves.size === 3, `audio already in place is found there (${JSON.stringify([...r.moves])})`);
	assert(r.songs.length === 6 && r.songs.find((s) => s.path === 'House/broken.mp3')?.fingerprint === null && !r.songs.some((s) => s.path.includes('._')), 'every song is listed, unreadable ones without a fingerprint, companions not at all');
	assert(r.fingerprints.size === 6, 'the planned copies come with their fingerprints');
	assert(seen.at(-1) === '6/6', `progress counts the songs (${seen.join(' ')})`);
	assert(same(listing(root), before), 'nothing on the stick changed');

	// Two library files with the same audio need two songs to move.
	copy(L('alpha.mp3'), L('alpha again.mp3'));
	await addFile('f-alpha2', L('alpha again.mp3'));
	const two = await findReusable(db, root, ['House'], [plan('f-alpha', L('alpha.mp3'), at('alpha.mp3')), plan('f-alpha2', L('alpha again.mp3'), at('alpha again.mp3'))]);
	assert(two.moves.size === 1, 'one song is never promised to two tracks');

	// Moving.
	assert(moveIntoPlace(root, 'House/01 Another name.mp3', at('alpha.mp3')) && existsSync(join(root, at('alpha.mp3'))) && !existsSync(join(root, 'House/01 Another name.mp3')), 'a song moves into place');
	assert(moveIntoPlace(root, at('gone.mp3'), at('gone.mp3')) && existsSync(join(root, at('gone.mp3'))), 'one already there stays');
	writeFileSync(join(root, 'Contents/Synth/Blocked'), 'a file where a folder should be');
	assert(!moveIntoPlace(root, 'House/beta.mp3', '/Contents/Synth/Blocked/beta.mp3') && existsSync(join(root, 'House/beta.mp3')), "a move that can't happen leaves the song where it was");

	copy(L('spare.mp3'), join(root, at('occupied.mp3')));
	const size = statSync(join(root, at('occupied.mp3'))).size;
	assert(!moveIntoPlace(root, 'House/beta.mp3', at('occupied.mp3')) && existsSync(join(root, 'House/beta.mp3')) && statSync(join(root, at('occupied.mp3'))).size === size, 'a move never lands on top of another song');

	const stopped = new AbortController();
	stopped.abort();
	const cut = await findReusable(db, root, ['House'], [], { signal: stopped.signal });
	assert(cut.moves.size === 0, 'a stopped check promises nothing');
}

// 2. What can be cleared.
{
	const root = join(dir, 'clear');
	retag(L('alpha.mp3'), join(root, 'House/alpha.mp3'));
	writeFileSync(join(root, 'House/._alpha.mp3'), 'companion');
	retag(L('spare.mp3'), join(root, 'House/spare.mp3'));
	tone(join(root, 'House/unknown.mp3'), 3100);
	writeFileSync(join(root, 'House/broken.mp3'), 'not audio');
	copy(L('gone.mp3'), join(root, 'House/gone.mp3'));
	copy(L('alpha.mp3'), join(root, 'Sets/Deep/alpha.mp3'));
	writeFileSync(join(root, 'Sets/Deep/.DS_Store'), 'x');
	writeFileSync(join(root, 'Sets/Deep/._old.mp3'), 'x');
	copy(L('alpha.mp3'), join(root, 'Covers/alpha.mp3'));
	writeFileSync(join(root, 'Covers/cover.jpg'), 'x');
	const folders = ['House', 'Sets/Deep', 'Covers'];
	const { songs } = await findReusable(db, root, folders, []);
	rmSync(L('gone.mp3'));
	const left = await clearOldFolders(db, root, folders, songs, new Set([(await audioFingerprint(L('alpha.mp3')))]));
	assert(!existsSync(join(root, 'House/alpha.mp3')) && !existsSync(join(root, 'House/._alpha.mp3')), 'a song Booth put on the stick goes, with its companion file');
	assert(!existsSync(join(root, 'House/spare.mp3')), 'a song that is in the library goes');
	assert(same([...left].sort(), ['House/broken.mp3', 'House/gone.mp3', 'House/unknown.mp3']) && left.every((p) => existsSync(join(root, p))), `unknown, unreadable, and songs whose library file is gone stay (${left.join(', ')})`);
	assert(!existsSync(join(root, 'Sets')) && existsSync(root), 'an emptied folder goes, with its emptied parent');
	assert(same(readdirSync(join(root, 'Covers')), ['cover.jpg']), 'a folder with a picture in it stays');
	const lone = join(dir, 'lone');
	copy(L('alpha.mp3'), join(lone, 'Only/alpha.mp3'));
	const one = await findReusable(db, lone, ['Only'], []);
	await clearOldFolders(db, lone, ['Only'], one.songs, new Set());
	assert(existsSync(lone) && readdirSync(lone).length === 0, 'the top of the stick itself is never removed');
}

// 3. A library file changed since it was fingerprinted is no proof.
{
	const root = join(dir, 'stale');
	copy(L('spare.mp3'), join(root, 'House/spare.mp3'));
	const fp = await audioFingerprint(L('spare.mp3'));
	tone(L('changed.mp3'), 4000);
	db.prepare(`UPDATE audio_file SET path = ? WHERE id = 'f-spare'`).run(L('changed.mp3'));
	const left = await clearOldFolders(db, root, ['House'], [{ path: 'House/spare.mp3', fingerprint: fp }], new Set());
	assert(same(left, ['House/spare.mp3']), 'a stored fingerprint the file no longer has does not clear a song');
	db.prepare(`UPDATE audio_file SET path = ? WHERE id = 'f-spare'`).run(L('spare.mp3'));
}

// 4. A library file that lives on the stick (a folder source pointing at it).
{
	const root = join(dir, 'source');
	tone(join(root, 'House/mine.mp3'), 5000);
	copy(join(root, 'House/mine.mp3'), join(root, 'House/mine copy.mp3'));
	const fp = await audioFingerprint(join(root, 'House/mine.mp3'));
	await addFile('f-mine', join(root, 'House/mine.mp3'), fp);
	const only = join(dir, 'source-only');
	tone(join(only, 'House/solo.mp3'), 5200);
	await addFile('f-solo', join(only, 'HOUSE/solo.mp3')); // FAT folds case
	const r = await findReusable(db, root, ['House'], [plan('f-mine', join(root, 'House/mine.mp3'), at('mine.mp3'))]);
	assert(r.moves.get('f-mine') === 'House/mine copy.mp3', 'the library file itself never moves; another copy may');
	const s = await findReusable(db, only, ['House'], [plan('f-solo', join(only, 'House/solo.mp3'), at('solo.mp3'))]);
	assert(s.moves.size === 0, 'a library file on the stick is never moved');
	const left = await clearOldFolders(db, root, ['House'], r.songs, new Set());
	assert(existsSync(join(root, 'House/mine.mp3')) && existsSync(join(root, 'House/mine copy.mp3')) && same(left, ['House/mine copy.mp3']), `it isn't a safe copy of anything on the stick (${left.join(', ')})`);
	await clearOldFolders(db, root, ['House'], r.songs, new Set([fp]));
	assert(existsSync(join(root, 'House/mine.mp3')) && !existsSync(join(root, 'House/mine copy.mp3')), 'and is never removed, even once the audio is on the stick');
}

// 5. Files with no audio all fingerprint the same: never the same song.
{
	const NOTHING = 'd41d8cd98f00b204e9800998ecf8427e';
	const root = join(dir, 'nothing');
	copy(L('alpha.mp3'), join(root, 'House/x.mp3'));
	tone(L('hollow.mp3'), 900);
	await addFile('f-hollow', L('hollow.mp3'), NOTHING);
	const r = await findReusable(db, root, ['House'], [plan('f-hollow', L('hollow.mp3'), at('hollow.mp3'))]);
	assert(r.moves.size === 0 && !r.fingerprints.has('f-hollow'), 'a library file with no audio matches nothing');
	const songs: OldSong[] = [{ path: 'House/x.mp3', fingerprint: NOTHING }];
	const left = await clearOldFolders(db, root, ['House'], songs, new Set([NOTHING]));
	assert(same(left, ['House/x.mp3']) && existsSync(join(root, 'House/x.mp3')), 'and a song with no audio is never cleared');
}

rmSync(dir, { recursive: true, force: true });
if (failures) process.exit(1);
