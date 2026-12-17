// The sync engine end to end on a scratch "stick" folder: first sync, a sync
// with nothing to do, dropping a playlist, the player's history, a sync cut
// short, rekordbox checks and takeover, and running out of space.
// Needs ffmpeg; also runs scripts/cdj-validate.sh on the result.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'booth-engine-'));
process.env.BOOTH_ANALYSIS_PATH = join(dir, 'analysis');
mkdirSync(join(dir, 'analysis'), { recursive: true });
const { runMigrations } = await import('../src/lib/server/db/migrate');
const { collate } = await import('../src/lib/server/library/collate');
const { addTrack, createPlaylist } = await import('../src/lib/server/library/playlists');
const { saveAnalysis, waveformPath } = await import('../src/lib/server/analysis/store');
const { waveforms, encodeWaveforms } = await import('../src/lib/server/analysis/waveform');
const { syncStick } = await import('../src/lib/server/stick/engine');
const { readRecord } = await import('../src/lib/server/stick/record');
const { readHistory, historyEntryRow, readTableRows } = await import('../src/lib/server/cdj/pdbRead');
const { buildDatabase, Table, rawRow, deviceString, STATIC_ROWS, hex } = await import('../src/lib/server/cdj/pdb');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const quiet = { rekordboxRunning: () => false, freeBytes: () => 1e12 };

// A library of four tracks on disk, analysed, in two playlists sharing one track.
const lib = join(dir, 'lib');
mkdirSync(lib);
const names = ['alpha', 'beta', 'gamma', 'delta'];
for (const [i, k] of names.entries()) {
	Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=${300 + i * 100}:duration=8`, '-metadata', `title=${k}`, '-c:a', 'libmp3lame', '-b:a', '128k', join(lib, `${k}.mp3`)]);
}
writeFileSync(join(lib, 'big.flac'), ''); // placeholder so the folder isn't empty
// One track with an embedded cover, for artwork.
Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=300x300:d=1', '-frames:v', '1', join(lib, 'cover.png')]);
Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-i', join(lib, 'beta.mp3'), '-i', join(lib, 'cover.png'), '-map', '0:a', '-map', '1:v', '-c:a', 'copy', '-c:v', 'mjpeg', '-id3v2_version', '3', '-disposition:v', 'attached_pic', join(lib, 'beta-art.mp3')]);
Bun.spawnSync(['mv', join(lib, 'beta-art.mp3'), join(lib, 'beta.mp3')]);
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Tones', artist: 'Synth', year: 2024 }],
	tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Synth', album: 'Tones', position: String(i + 1), filePath: join(lib, `${k}.mp3`), releaseExternalId: 'alb', durationMs: 8000 })),
});
const w = waveforms(new Float32Array(22050 * 8).map((_, i) => Math.sin(i / 9) * 0.6), 22050);
for (const k of names) {
	db.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, join(lib, `${k}.mp3`));
	writeFileSync(waveformPath(`f-${k}`) + '.tmp', encodeWaveforms(w));
	saveAnalysis(db, `f-${k}`, { size: 1, mtimeMs: 1 }, { status: 'ok', durationMs: 8000, grid: { periodMs: 500, offsetMs: 0, barPhase: 0, shiftMs: 0 }, bpm: 120, waveforms: w }, waveformPath(`f-${k}`) + '.tmp');
}
// Booth's key for two tracks (the same one), a Camelot tag on the third, nothing on the fourth.
db.exec(`UPDATE file_analysis SET key = 'F#m', key_confidence = 0.9 WHERE file_id IN ('f-alpha', 'f-beta')`);
db.prepare(`UPDATE audio_file SET tags = ? WHERE id = 'f-gamma'`).run(JSON.stringify({ key: '6B' }));
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
const p1 = createPlaylist(db, 'First');
const p2 = createPlaylist(db, 'Second');
for (const k of ['alpha', 'beta']) addTrack(db, p1.id, id[k]);
for (const k of ['beta', 'gamma']) addTrack(db, p2.id, id[k]);
const both = { folderIds: [], playlistIds: [p1.id, p2.id] };

const stick = join(dir, 'stick');
mkdirSync(join(stick, 'Music'), { recursive: true });
writeFileSync(join(stick, 'Music/mine.mp3'), 'a file of mine');

// 1. First sync.
const r1 = await syncStick(db, stick, both, quiet);
assert(r1.ok && r1.copied === 3, `first sync copies three files (${JSON.stringify(r1)})`);
const rec1 = readRecord(stick)!;
assert(rec1.tracks.length === 3 && existsSync(join(stick, 'PIONEER/rekordbox/export.pdb')) && existsSync(join(stick, 'PIONEER/rekordbox/exportExt.pdb')), 'record and both databases written');
assert(rec1.tracks.every((t) => existsSync(join(stick, t.usbPath)) && existsSync(join(stick, t.anlz.folder, `${t.anlz.stem}.DAT`)) && existsSync(join(stick, t.anlz.folder, `${t.anlz.stem}.EXT`))), 'audio and analysis for every track');
const validate = Bun.spawnSync(['scripts/cdj-validate.sh', stick]);
assert(validate.exitCode === 0, `both parsers accept the stick (${validate.stdout.toString().trim()} ${validate.stdout.toString().includes('FAIL') ? validate.stdout.toString() : ''})`);
// Keys on the player (BOO-87): the key each track shows in Booth, one row per key; none for a track without one.
const stickKeys = (root: string): Record<string, string | null> => {
	const pdb = readFileSync(join(root, 'PIONEER/rekordbox/export.pdb'));
	const u32 = (r: Uint8Array, at: number) => new DataView(r.buffer, r.byteOffset, r.byteLength).getUint32(at, true);
	const rows = readTableRows(pdb, Table.keys);
	const name = new Map(rows.map((r) => [u32(r, 0), String.fromCharCode(...r.subarray(9, 8 + (r[8] >> 1)))]));
	if (name.size !== rows.length) return { duplicate: 'ids' };
	if (new Set(name.values()).size !== rows.length) return { duplicate: 'names' };
	const fileOf = new Map(readRecord(root)!.tracks.map((t) => [t.stickTrackId, t.fileId]));
	return Object.fromEntries(readTableRows(pdb, Table.tracks).map((r) => [fileOf.get(u32(r, 0x48))!, u32(r, 0x20) ? (name.get(u32(r, 0x20)) ?? 'dangling') : null]));
};
assert(JSON.stringify(stickKeys(stick)) === JSON.stringify({ 'f-alpha': 'F#m', 'f-beta': 'F#m', 'f-gamma': 'Bb' }), `tracks carry the key Booth shows, its own analysis or the file's tag (${JSON.stringify(stickKeys(stick))})`);
const lists = Bun.spawnSync([join(process.env.HOME!, '.cargo/bin/rekordcrate'), 'list-playlists', join(stick, 'PIONEER/rekordbox/export.pdb')]).stdout.toString();
assert(lists.includes('First') && lists.includes('Second'), 'playlists on the stick');

// 2. Nothing changed.
const mtimes = rec1.tracks.map((t) => statSync(join(stick, t.usbPath)).mtimeMs);
const r2 = await syncStick(db, stick, both, quiet);
assert(r2.ok && r2.copied === 0 && r2.kept === 3, 'second sync copies nothing');
assert(readRecord(stick)!.tracks.every((t, i) => statSync(join(stick, t.usbPath)).mtimeMs === mtimes[i]), 'audio untouched');
assert(JSON.stringify(readRecord(stick)!.tracks.map((t) => t.stickTrackId).sort()) === JSON.stringify(rec1.tracks.map((t) => t.stickTrackId).sort()), 'same track ids');

// A key that changes in Booth reaches the stick at the next sync, with no audio or analysis rewritten.
db.exec(`UPDATE file_analysis SET key = 'Am' WHERE file_id = 'f-beta'`);
const { previewSync } = await import('../src/lib/server/stick/engine');
const pKey = previewSync(db, stick, both, quiet);
assert(pKey.rekey === 1 && !pKey.add && !pKey.recopy && !pKey.reanalyse, `the preview says one key is out of date (${pKey.rekey})`);
const rKey = await syncStick(db, stick, both, quiet);
assert(rKey.ok && rKey.copied === 0 && rKey.reanalysed === 0 && stickKeys(stick)['f-beta'] === 'Am' && stickKeys(stick)['f-alpha'] === 'F#m', `a changed key goes out (${JSON.stringify(stickKeys(stick))})`);

assert(previewSync(db, stick, both, quiet).rekey === 0, 'and then nothing is');
// A stick from before keys went out: the tracks that have one count.
const { writeRecord } = await import('../src/lib/server/stick/record');
const keyed = readRecord(stick)!;
writeRecord(stick, { ...keyed, tracks: keyed.tracks.map(({ key: _, ...t }) => t) });
assert(previewSync(db, stick, both, quiet).rekey === 3, 'an older stick wants its keys');
writeRecord(stick, keyed);

// 3. The player's history: one entry for a track that stays (beta), one for one that will go (alpha).
const idOf = (k: string) => readRecord(stick)!.tracks.find((t) => t.fileId === `f-${k}`)!.stickTrackId;
const pdbPath = join(stick, 'PIONEER/rekordbox/export.pdb');
const current = readFileSync(pdbPath);
const withHistory = (extraTrackRow = false) => buildDatabase(Object.values(Table).map((type) => ({
	type,
	rows: type === Table.historyPlaylists ? [() => { const s = deviceString('HISTORY 001').bytes; const o = new Uint8Array(4 + s.length); new DataView(o.buffer).setUint32(0, 1, true); o.set(s, 4); return o; }]
		: type === Table.historyEntries ? [historyEntryRow({ trackId: idOf('beta'), playlistId: 1, entryIndex: 1 }), historyEntryRow({ trackId: idOf('alpha'), playlistId: 1, entryIndex: 2 })]
		: type === Table.tracks && extraTrackRow ? [...readTableRows(current, type).map(rawRow), rawRow(readTableRows(current, type)[0])]
		: readTableRows(current, type).map(rawRow),
})));
// Something rewrote the track table: Booth asks before taking the stick back.
writeFileSync(pdbPath, withHistory(true));
const asked = await syncStick(db, stick, { folderIds: [], playlistIds: [p2.id] }, quiet);
assert(!asked.ok && asked.problem.kind === 'takeover-needed' && asked.problem.reason === 'rekordbox-changed', 'a database rewritten elsewhere needs confirming');
// The player only added history: no question asked.
writeFileSync(pdbPath, withHistory());

// 4. Drop the first playlist (alpha goes, beta stays because Second has it), confirming.
const planted = join(stick, 'PIONEER/USBANLZ/P999/00000ABC/ANLZ0000.DAT');
mkdirSync(join(stick, 'PIONEER/USBANLZ/P999/00000ABC'), { recursive: true });
writeFileSync(planted, 'the player analysed something');
const alphaPath = readRecord(stick)!.tracks.find((t) => t.fileId === 'f-alpha')!.usbPath;
const r4 = await syncStick(db, stick, { folderIds: [], playlistIds: [p2.id] }, quiet);
assert(r4.ok, `history alone needs no takeover (${JSON.stringify(r4)})`);
assert(r4.ok && r4.removed === 1 && !existsSync(join(stick, alphaPath)), 'dropped track removed');
assert(existsSync(join(stick, 'Music/mine.mp3')) && existsSync(planted), 'files Booth did not write survive');
const h = readHistory(readFileSync(pdbPath));
assert(h.playlists.length === 1 && h.entries.length === 1 && h.entries[0].trackId === idOf('beta'), 'history kept for the track that stayed, dropped for the one that went');

// 5. Cut short after the first copy: the stick still has the previous set.
addTrack(db, p2.id, id['delta']);
addTrack(db, p2.id, id['alpha']);
const before = readFileSync(pdbPath);
const ac = new AbortController();
const cut = await syncStick(db, stick, { folderIds: [], playlistIds: [p2.id] }, { ...quiet, signal: ac.signal, onProgress: (p) => { if (p.phase === 'copying' && p.done === 1) ac.abort(); } });
assert(!cut.ok || cut.copied < 2, 'the sync stopped');
assert(Buffer.compare(readFileSync(pdbPath), before) === 0, 'database untouched by the cut-short sync');
const r5 = await syncStick(db, stick, { folderIds: [], playlistIds: [p2.id] }, quiet);
assert(r5.ok && readRecord(stick)!.tracks.length === 4, 'the next sync completes');
assert(stickKeys(stick)['f-delta'] === null, 'a track with no key has none on the stick');

// 6. rekordbox running; a stick with someone else's export; no space.
const blocked = await syncStick(db, stick, both, { ...quiet, rekordboxRunning: () => true });
assert(!blocked.ok && blocked.problem.kind === 'rekordbox-running', 'refuses while rekordbox runs');
const foreign = join(dir, 'foreign');
mkdirSync(join(foreign, 'PIONEER/rekordbox'), { recursive: true });
writeFileSync(join(foreign, 'PIONEER/rekordbox/export.pdb'), before);
// rekordbox's artwork sits where Booth will put its own: Booth's must win.
mkdirSync(join(foreign, 'PIONEER/Artwork/00001'), { recursive: true });
writeFileSync(join(foreign, 'PIONEER/Artwork/00001/a1.jpg'), "rekordbox's picture");
const take = await syncStick(db, foreign, both, quiet);
assert(!take.ok && take.problem.kind === 'takeover-needed' && take.problem.reason === 'rekordbox-export', 'a rekordbox stick needs a takeover');
const took = await syncStick(db, foreign, both, { ...quiet, confirmTakeover: true });
assert(took.ok && readRecord(foreign) !== null, 'confirmed takeover syncs');
const art = readRecord(foreign)!.tracks.find((t) => t.artworkId)?.artworkId;
assert(!!art && readFileSync(join(foreign, `PIONEER/Artwork/00001/a${art}.jpg`)).toString() !== "rekordbox's picture", "Booth's artwork replaces rekordbox's at the same path");
// A drive set up (empty record) but never synced, holding a rekordbox export with history.
const setUp = join(dir, 'setup');
mkdirSync(join(setUp, 'PIONEER/rekordbox'), { recursive: true });
writeFileSync(join(setUp, 'PIONEER/rekordbox/export.pdb'), readFileSync(pdbPath));
writeRecord(setUp, { version: 1, stickId: 'set-up', writtenAt: '', pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] });
const fresh = await syncStick(db, setUp, both, quiet);
assert(!fresh.ok && fresh.problem.kind === 'takeover-needed' && fresh.problem.reason === 'rekordbox-export', 'set up but never synced: the export is rekordbox\'s');
const freshOk = await syncStick(db, setUp, both, { ...quiet, confirmTakeover: true });
assert(freshOk.ok && readHistory(readFileSync(join(setUp, 'PIONEER/rekordbox/export.pdb'))).entries.length === 0, "rekordbox's history isn't carried into Booth's database");
// 7. A takeover that clears rekordbox's leftovers, and one that keeps them.
const { trackRow } = await import('../src/lib/server/cdj/pdb');
const { anlzFolder, withPath } = await import('../src/lib/server/cdj/anlz');
const { cpSync, readdirSync } = await import('node:fs');
const boothAlpha = readRecord(foreign)!.tracks.find((t) => t.usbPath.includes('alpha'))!.usbPath;
const OLD = '/Contents/Old Artist/Old Album/old.mp3';
const oldSlot = `${anlzFolder(OLD)}/ANLZ0000`;
const rbRow = (tid: number, filePath: string, analyzePath: string) => trackRow({
	id: tid, title: 't', artistId: 0, albumId: 0, genreId: 0, labelId: 0, keyId: 0, artworkId: 0, sampleRate: 44100, sampleDepth: 16,
	bitrate: 128, fileSize: 1, fileType: 1, durationSec: 8, tempoCenti: 12000, trackNumber: 0, discNumber: 0, year: 0, rating: 0, colorId: 0,
	dateAdded: '2024-01-01', analyzePath, analyzeDate: '2024-01-01', comment: '', mixName: '', releaseDate: '', filename: filePath.split('/').pop()!, filePath,
});
const rbTables: Partial<Record<number, ReturnType<typeof rawRow>[]>> = {
	[Table.tracks]: [
		rbRow(1, OLD, `${oldSlot}.DAT`),
		rbRow(2, boothAlpha, `${anlzFolder(boothAlpha)}/ANLZ0000.DAT`),
		rbRow(3, '/Music/mine.mp3', ''),
		rbRow(4, '/Contents/Old Artist/Old Album/../../../escape.mp3', ''),
	],
};
for (const [type, hexRows] of Object.entries(STATIC_ROWS)) rbTables[Number(type)] = hexRows!.map((h) => rawRow(hex(h)));
const rbPdb = buildDatabase(Object.values(Table).map((type) => ({ type, rows: rbTables[type] ?? [] })));
const template = readFileSync(join(stick, readRecord(stick)!.tracks[0].anlz.folder, `${readRecord(stick)!.tracks[0].anlz.stem}.DAT`));
const rbStick = join(dir, 'rb-clean');
mkdirSync(join(rbStick, 'PIONEER/rekordbox'), { recursive: true });
writeFileSync(join(rbStick, 'PIONEER/rekordbox/export.pdb'), rbPdb);
mkdirSync(join(rbStick, 'Contents/Old Artist/Old Album'), { recursive: true });
writeFileSync(join(rbStick, OLD), 'rekordbox audio');
mkdirSync(join(rbStick, dirname(boothAlpha)), { recursive: true });
writeFileSync(join(rbStick, boothAlpha), "rekordbox's alpha");
mkdirSync(join(rbStick, 'Music'), { recursive: true });
writeFileSync(join(rbStick, 'Music/mine.mp3'), 'mine');
writeFileSync(join(dir, 'escape.mp3'), 'outside the stick');
mkdirSync(join(rbStick, anlzFolder(OLD)), { recursive: true });
writeFileSync(join(rbStick, `${oldSlot}.DAT`), withPath(template, OLD));
writeFileSync(join(rbStick, `${oldSlot}.EXT`), withPath(template, OLD));
writeFileSync(join(rbStick, anlzFolder(OLD), 'ANLZ0001.DAT'), withPath(template, OLD)); // the player's own
writeFileSync(join(rbStick, anlzFolder(OLD), 'ANLZ0002.DAT'), withPath(template, '/Contents/Someone/else.mp3')); // another path's
const rbKeep = join(dir, 'rb-keep');
cpSync(rbStick, rbKeep, { recursive: true });

const pv = previewSync(db, rbStick, both, quiet);
assert(pv.needsTakeover === 'rekordbox-export' && pv.rekordboxLeftovers?.tracks === 1, `preview counts one leftover rekordbox track (${JSON.stringify(pv.rekordboxLeftovers)})`);
const cleared = await syncStick(db, rbStick, both, { ...quiet, confirmTakeover: true, clearRekordbox: true });
assert(cleared.ok && cleared.rekordboxRemoved === 1, `takeover with clearing removes one rekordbox track (${JSON.stringify(cleared.ok && cleared.rekordboxRemoved)})`);
assert(!existsSync(join(rbStick, 'Contents/Old Artist')), "rekordbox's old audio and its empty folders are gone");
const oldDir = join(rbStick, anlzFolder(OLD));
const leftAnlz = existsSync(oldDir) ? readdirSync(oldDir) : [];
assert(!leftAnlz.includes('ANLZ0001.DAT') && !leftAnlz.includes('ANLZ0000.EXT') && leftAnlz.includes('ANLZ0002.DAT'), `its analysis and the player's are gone, another path's stays (${leftAnlz.join(' ')})`);
assert(readFileSync(join(rbStick, 'Music/mine.mp3')).toString() === 'mine' && existsSync(join(dir, 'escape.mp3')), 'files outside /Contents, and outside the stick, stay');
assert(existsSync(join(rbStick, boothAlpha)) && readFileSync(join(rbStick, boothAlpha)).toString() !== "rekordbox's alpha", "a path Booth reuses holds Booth's copy");
assert(readRecord(rbStick)!.tracks.every((t) => existsSync(join(rbStick, t.usbPath)) && existsSync(join(rbStick, t.anlz.folder, `${t.anlz.stem}.DAT`))), "all of Booth's tracks and analysis are there");
const validate7 = Bun.spawnSync(['scripts/cdj-validate.sh', rbStick]);
assert(validate7.exitCode === 0, 'both parsers accept the cleared stick');
const keptRb = await syncStick(db, rbKeep, both, { ...quiet, confirmTakeover: true });
assert(keptRb.ok && keptRb.rekordboxRemoved === 0 && existsSync(join(rbKeep, OLD)) && existsSync(join(rbKeep, `${oldSlot}.DAT`)), 'a plain takeover keeps rekordbox\'s files');
assert(readFileSync(join(rbKeep, boothAlpha)).toString() === "rekordbox's alpha" && readRecord(rbKeep)!.tracks.every((t) => t.usbPath !== boothAlpha), "its version of a song Booth also has stays, with Booth's beside it (BOO-330)");
// A stick whose PIONEER folder was thrown away, its record put back by the service (BOO-268):
// the sync finds its songs at the old paths, without a second copy of each file.
{
	const { restoreRecord } = await import('../src/lib/server/stick/service');
	const lost = join(dir, 'lost');
	const first = await syncStick(db, lost, both, quiet);
	const id = first.ok ? first.stickId : '';
	const filesOf = (root: string): string[] => readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
	const audioBefore = filesOf(join(lost, 'Contents')).sort();
	rmSync(join(lost, 'PIONEER'), { recursive: true });
	restoreRecord({ mountPoint: lost, name: 'lost', uuid: 'fake-lost', fsType: 'exfat', totalBytes: 0, freeBytes: 0, stickId: id, hasRekordboxExport: false, recordLost: true });
	const again = await syncStick(db, lost, both, quiet);
	assert(again.ok && again.stickId === id, 'a stick with its record put back syncs as the same stick');
	assert(JSON.stringify(filesOf(join(lost, 'Contents')).sort()) === JSON.stringify(audioBefore), 'its audio is found in place, no second copies');
	assert(Bun.spawnSync(['scripts/cdj-validate.sh', lost]).exitCode === 0, 'both parsers accept it');
}
// A ticked playlist with nothing in it right now goes on empty, and the stick stays valid (BOO-267).
{
	const hollow = createPlaylist(db, 'Nothing yet');
	const withEmpty = { folderIds: [], playlistIds: [p1.id, hollow.id] };
	const es = join(dir, 'with-empty');
	const r = await syncStick(db, es, withEmpty, quiet);
	// Short names are stored as plain ASCII in the playlist tree row.
	const pdbBytes = r.ok ? readFileSync(join(es, 'PIONEER/rekordbox/export.pdb')) : Buffer.alloc(0);
	assert(r.ok && pdbBytes.includes('Nothing yet') && pdbBytes.includes('First'), 'the empty playlist is on the stick beside the full one');
	assert(Bun.spawnSync(['scripts/cdj-validate.sh', es]).exitCode === 0, 'both parsers accept a stick with an empty playlist');
}
// 8. A stick that already had playlist folders (BOO-269): its own library and sticks.
{
	const lib8 = join(dir, 'lib8');
	mkdirSync(lib8);
	const tone = (path: string, hz: number, secs = 3) => {
		mkdirSync(dirname(path), { recursive: true });
		Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${secs}`, path]);
	};
	const songs = ['one.mp3', 'two.mp3', 'three.mp3', 'lossless.flac', 'long.wav'];
	for (const [i, n] of songs.entries()) tone(join(lib8, n), 400 + i * 110, n === 'long.wav' ? 60 : 3);
	const db8 = new Database(':memory:');
	db8.exec('PRAGMA foreign_keys = ON');
	runMigrations(db8);
	collate(db8, 'local', {
		releases: [{ externalId: 'alb', title: 'Tones', artist: 'Synth', year: 2024 }],
		tracks: songs.map((k, i) => ({ externalId: `g-${k}`, title: k, artist: 'Synth', album: 'Tones', position: String(i + 1), filePath: join(lib8, k), releaseExternalId: 'alb', durationMs: 3000 })),
	});
	for (const k of songs) db8.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES (?, ?)`).run(`g-${k}`, join(lib8, k));
	// Stored, as a real library's are, so the clean-up can tell the library has this one.
	const { audioFingerprint } = await import('../src/lib/server/library/fingerprint');
	db8.prepare(`UPDATE audio_file SET fingerprint = ? WHERE id = 'g-lossless.flac'`).run(await audioFingerprint(join(lib8, 'lossless.flac')));
	const tid = Object.fromEntries((db8.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
	const list = (name: string, ...ks: string[]) => {
		const p = createPlaylist(db8, name);
		for (const k of ks) addTrack(db8, p.id, tid[k]);
		return p.id;
	};
	const first = list('First', 'one.mp3', 'two.mp3');
	const second = list('Second', 'two.mp3', 'three.mp3');
	const losslessList = list('Lossless', 'lossless.flac');
	const longList = list('Long', 'long.wav');
	const sel = (...playlistIds: string[]) => ({ folderIds: [], playlistIds });
	const retag = (k: string, to: string) => {
		mkdirSync(dirname(to), { recursive: true });
		Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-i', join(lib8, k), '-c', 'copy', '-metadata', 'title=Old title', to]);
	};
	const used = (name: string) => {
		const root = join(dir, name);
		retag('one.mp3', join(root, 'First/01 one.mp3'));
		retag('two.mp3', join(root, 'First/02 two.mp3'));
		retag('two.mp3', join(root, 'Second/01 two.mp3'));
		retag('three.mp3', join(root, 'Second/02 three.mp3'));
		tone(join(root, 'Second/unknown.mp3'), 3000);
		return root;
	};
	const oldFolders = [{ path: 'First', playlistId: first }, { path: 'Second', playlistId: second }];
	const shas = (root: string, under = '') => Object.fromEntries((existsSync(join(root, under)) ? readdirSync(join(root, under), { recursive: true, withFileTypes: true }) : []).filter((e) => e.isFile())
		.map((e) => join(e.parentPath, e.name)).sort().map((p) => [p.slice(root.length + 1), new Bun.CryptoHasher('sha1').update(readFileSync(p)).digest('hex')]));
	const audioOn = async (root: string) => new Set(await Promise.all(Object.keys(shas(root)).filter((p) => /\.(mp3|flac|wav|aif)$/.test(p)).map((p) => audioFingerprint(join(root, p)))));

	const a = used('old-moved');
	const ra = await syncStick(db8, a, sel(first, second), { ...quiet, oldFolders });
	assert(ra.ok && ra.reused === 3 && ra.copied === 0 && JSON.stringify(ra.leftInOldFolders) === '["Second/unknown.mp3"]', `songs already on the stick move into place (${JSON.stringify(ra)})`);
	assert(!existsSync(join(a, 'First')) && JSON.stringify(readdirSync(join(a, 'Second'))) === '["unknown.mp3"]', 'the old folders are cleared, apart from the song Booth does not know');
	assert(readRecord(a)!.tracks.length === 3 && readRecord(a)!.tracks.every((t) => statSync(join(a, t.usbPath)).size === t.size), 'moved songs are in the record');
	assert(Bun.spawnSync(['scripts/cdj-validate.sh', a]).exitCode === 0, 'both parsers accept the taken-over stick');
	const again = await syncStick(db8, a, sel(first, second), quiet);
	assert(again.ok && again.copied === 0 && again.reused === 0 && again.kept === 3, 'the next sync has nothing to do');

	const b = used('old-kept');
	const bBefore = { ...shas(b, 'First'), ...shas(b, 'Second') };
	const rb = await syncStick(db8, b, sel(first, second), quiet);
	assert(rb.ok && rb.copied === 3 && rb.reused === 0 && rb.leftInOldFolders.length === 0 && JSON.stringify({ ...shas(b, 'First'), ...shas(b, 'Second') }) === JSON.stringify(bBefore), 'without being asked, the old folders are untouched');

	const c = used('old-unticked');
	const cBefore = shas(c, 'Second');
	const rc = await syncStick(db8, c, sel(first), { ...quiet, oldFolders });
	assert(rc.ok && rc.reused === 2 && JSON.stringify(shas(c, 'Second')) === JSON.stringify(cBefore) && !existsSync(join(c, 'First')), "a folder whose playlist isn't ticked is untouched");

	const d = join(dir, 'old-flac');
	mkdirSync(join(d, 'Lossless'), { recursive: true });
	writeFileSync(join(d, 'Lossless/lossless.flac'), readFileSync(join(lib8, 'lossless.flac')));
	const flacFolder = [{ path: 'Lossless', playlistId: losslessList }];
	const rd = await syncStick(db8, d, sel(losslessList), { ...quiet, oldFolders: flacFolder });
	assert(rd.ok && rd.copied === 1 && rd.reused === 0 && rd.conversions === 1 && !existsSync(join(d, 'Lossless')), 'a song that needs converting is converted, then the original goes');

	const e = join(dir, 'old-failed');
	mkdirSync(join(e, 'Lossless'), { recursive: true });
	writeFileSync(join(e, 'Lossless/lossless.flac'), readFileSync(join(lib8, 'lossless.flac')));
	mkdirSync(join(e, 'Contents/Synth'), { recursive: true });
	writeFileSync(join(e, 'Contents/Synth/Tones'), 'a file where the folder should be');
	// The library's own copy is still there, so the song would be safe to clear; a track that didn't reach the stick must still keep its original.
	const re = await syncStick(db8, e, sel(losslessList), { ...quiet, oldFolders: flacFolder });
	assert(re.ok && re.failed.length === 1 && existsSync(join(e, 'Lossless/lossless.flac')), `a track that can't be converted keeps its original (${JSON.stringify(re.ok && re.failed)})`);

	const MARGIN = 20 * 1024 ** 2;
	const f = used('old-full');
	const rf = await syncStick(db8, f, sel(first, second), { ...quiet, oldFolders, freeBytes: () => MARGIN + 1000 });
	assert(rf.ok && rf.reused === 3, 'a nearly full stick syncs when its songs can be reused');
	const g = used('old-too-full');
	const gBefore = JSON.stringify(shas(g));
	const rg = await syncStick(db8, g, sel(first, second, longList), { ...quiet, oldFolders, freeBytes: () => MARGIN + 1000 });
	assert(!rg.ok && rg.problem.kind === 'no-space' && JSON.stringify(shas(g)) === gBefore, 'one that still does not fit stops with nothing changed');

	// Something already sits where Booth would put a song: a rekordbox export's own version, say.
	const CONTENTS = 'Contents/Synth/Tones';
	const k = used('old-occupied');
	tone(join(k, CONTENTS, 'one.mp3'), 2600);
	tone(join(k, CONTENTS, 'two.mp3'), 2700);
	db8.prepare(`INSERT INTO audio_file (id, path) VALUES ('g-there', ?)`).run(join(k, CONTENTS, 'two.mp3'));
	tone(join(k, CONTENTS, 'lossless.aif'), 2800);
	const kBefore = shas(k, 'Contents');
	const rk = await syncStick(db8, k, sel(first, second, losslessList), { ...quiet, oldFolders });
	const kAfter = shas(k, 'Contents');
	assert(rk.ok && rk.reused === 3 && rk.copied === 1 && Object.entries(kBefore).every(([p, sha]) => kAfter[p] === sha), `a different song already at a path is never overwritten, by a move or a copy (${JSON.stringify(kAfter)})`);
	assert(readRecord(k)!.tracks.every((t) => !(t.usbPath.slice(1) in kBefore) && existsSync(join(k, t.usbPath)) && t.anlz.folder === anlzFolder(t.usbPath)) && Bun.spawnSync(['scripts/cdj-validate.sh', k]).exitCode === 0, "Booth's songs go beside it, and the database points at them");

	// The library file itself at that path: Booth mustn't take it on as its own copy, or it would go when unticked.
	const m = join(dir, 'old-library-there');
	mkdirSync(join(m, CONTENTS), { recursive: true });
	mkdirSync(join(m, 'First'), { recursive: true });
	writeFileSync(join(m, CONTENTS, 'one.mp3'), readFileSync(join(lib8, 'one.mp3')));
	db8.prepare(`UPDATE audio_file SET path = ? WHERE id = 'g-there'`).run(join(m, CONTENTS, 'one.mp3'));
	const rm = await syncStick(db8, m, sel(first), { ...quiet, oldFolders });
	assert(rm.ok && !readRecord(m)!.tracks.some((t) => t.usbPath === `/${CONTENTS}/one.mp3`) && existsSync(join(m, CONTENTS, 'one.mp3')), "a library file on the stick isn't taken on as Booth's copy");
	db8.prepare(`DELETE FROM audio_file WHERE id = 'g-there'`).run();

	// A converted song left by a sync that was cut short is Booth's own: no second copy.
	const c2 = join(dir, 'old-flac-cut');
	mkdirSync(join(c2, 'Lossless'), { recursive: true });
	writeFileSync(join(c2, 'Lossless/lossless.flac'), readFileSync(join(lib8, 'lossless.flac')));
	writeRecord(c2, { version: 1, stickId: 'cut', writtenAt: '', pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] });
	const halt = new AbortController();
	const cut1 = await syncStick(db8, c2, sel(losslessList), { ...quiet, oldFolders: flacFolder, signal: halt.signal, onProgress: (p) => { if (p.phase === 'copying' && p.done === 1) halt.abort(); } });
	const cut2 = await syncStick(db8, c2, sel(losslessList), { ...quiet, oldFolders: flacFolder });
	assert(!cut1.ok && cut2.ok && JSON.stringify(Object.keys(shas(c2, 'Contents'))) === JSON.stringify([`${CONTENTS}/lossless.aif`]), `a converted song is written again in place (${Object.keys(shas(c2, 'Contents')).join(', ')})`);

	// Pulled while the old folders are being cleared: not a finished sync.
	const pulled = used('old-pulled');
	const pulledRun = await syncStick(db8, pulled, sel(first, second), { ...quiet, oldFolders, onProgress: (p) => { if (p.phase === 'cleaning' && existsSync(join(pulled, 'PIONEER/booth/stick.json')) && readRecord(pulled)!.tracks.length) renameSync(pulled, `${pulled}-away`); } }).then((r) => r.ok, () => 'threw');
	renameSync(`${pulled}-away`, pulled);
	assert(pulledRun === 'threw', `a stick pulled while clearing isn't reported as synced (${pulledRun})`);
	const rp = await syncStick(db8, pulled, sel(first, second), { ...quiet, oldFolders });
	assert(rp.ok && rp.copied === 0 && rp.leftInOldFolders.includes('Second/unknown.mp3') && existsSync(join(pulled, 'Second/unknown.mp3')), 'and the next sync carries on from there');

	const h = used('old-cut');
	const tonesBefore = await audioOn(h);
	const stop = new AbortController();
	let moving = 0;
	const rh = await syncStick(db8, h, sel(first, second), { ...quiet, oldFolders, signal: stop.signal, onProgress: (p) => { if (p.phase === 'reusing' && p.current && ++moving === 2) stop.abort(); } });
	assert(!rh.ok && rh.problem.kind === 'cancelled' && moving === 2, 'stopped while moving');
	const tonesAfter = await audioOn(h);
	assert([...tonesBefore].every((t) => tonesAfter.has(t)), 'every song is still on the stick');
	const rh2 = await syncStick(db8, h, sel(first, second), { ...quiet, oldFolders });
	assert(rh2.ok && rh2.reused === 3 && rh2.copied === 0 && !existsSync(join(h, 'First')), `run again: nothing is copied twice (${JSON.stringify(rh2)})`);

	// 9. An ordinary sync never writes over a song that isn't Booth's either (BOO-330).
	const { restoreRecord } = await import('../src/lib/server/stick/service');
	const loseRecord = (root: string) => {
		rmSync(join(root, 'PIONEER'), { recursive: true });
		restoreRecord({ mountPoint: root, name: 'x', uuid: 'fake', fsType: 'exfat', totalBytes: 0, freeBytes: 0, stickId: 'fake-id', hasRekordboxExport: false, recordLost: true });
	};
	const intact = (root: string, was: Record<string, string>) => {
		const now = shas(root, 'Contents');
		return Object.entries(was).every(([p, sha]) => now[p] === sha);
	};
	const songsOn = (root: string) => Object.keys(shas(root, 'Contents')).map((p) => p.slice(CONTENTS.length + 1)).join(', ');

	const q = join(dir, 'plain-occupied');
	tone(join(q, CONTENTS, 'one.mp3'), 2600);
	tone(join(q, CONTENTS, 'lossless.aif'), 2800);
	const qBefore = shas(q, 'Contents');
	const rq = await syncStick(db8, q, sel(first, losslessList), quiet);
	assert(rq.ok && rq.copied === 3 && intact(q, qBefore), `a plain first sync leaves a different song at the same path alone (${songsOn(q)})`);
	assert(readRecord(q)!.tracks.every((t) => !(t.usbPath.slice(1) in qBefore) && existsSync(join(q, t.usbPath)) && t.anlz.folder === anlzFolder(t.usbPath)) && Bun.spawnSync(['scripts/cdj-validate.sh', q]).exitCode === 0, "Booth's copies go beside it, and the database points at them");
	const qAfter = songsOn(q);
	loseRecord(q);
	const rq2 = await syncStick(db8, q, sel(first, losslessList), quiet);
	assert(rq2.ok && songsOn(q) === qAfter && intact(q, qBefore) && readRecord(q)!.tracks.every((t) => !(t.usbPath.slice(1) in qBefore)), `with its record lost too: no second copies, and the other songs still untouched (${songsOn(q)})`);

	// A track added later, over a song that was there all along.
	tone(join(q, CONTENTS, 'three.mp3'), 2900);
	const threeBefore = shas(q, 'Contents');
	const rq3 = await syncStick(db8, q, sel(first, second, losslessList), quiet);
	assert(rq3.ok && rq3.copied === 1 && intact(q, threeBefore) && songsOn(q).includes('three (2).mp3'), `nor does a later sync (${songsOn(q)})`);
	assert((await syncStick(db8, q, sel(losslessList), quiet)).ok && intact(q, qBefore) && existsSync(join(q, CONTENTS, 'three.mp3')), "unticking removes only Booth's copies");

	// Converted songs are recognised when the record is lost, and after a later sync was cut short.
	const v = join(dir, 'plain-converted');
	await syncStick(db8, v, sel(first), quiet);
	const brake = new AbortController();
	const cutLater = await syncStick(db8, v, sel(first, losslessList), { ...quiet, signal: brake.signal, onProgress: (p) => { if (p.phase === 'copying' && p.done === 1) brake.abort(); } });
	const resumed = await syncStick(db8, v, sel(first, losslessList), quiet);
	assert(!cutLater.ok && resumed.ok && songsOn(v) === 'lossless.aif, one.mp3, two.mp3', `a later sync cut short leaves no second copy (${songsOn(v)})`);
	loseRecord(v);
	assert((await syncStick(db8, v, sel(losslessList, first), quiet)).ok && songsOn(v) === 'lossless.aif, one.mp3, two.mp3', `nor does a lost record with a converted song (${songsOn(v)})`);

	// Two library songs of the same name, planned in the other order after the record is lost.
	const twinPath = join(lib8, 'other/one.mp3');
	tone(twinPath, 1900);
	collate(db8, 'local', {
		releases: [{ externalId: 'alb', title: 'Tones', artist: 'Synth', year: 2024 }],
		tracks: [...songs.map((k, i) => ({ externalId: `g-${k}`, title: k, artist: 'Synth', album: 'Tones', position: String(i + 1), filePath: join(lib8, k), releaseExternalId: 'alb', durationMs: 3000 })), { externalId: 'g-twin', title: 'one twin', artist: 'Synth', album: 'Tones', position: '9', filePath: twinPath, releaseExternalId: 'alb', durationMs: 3000 }],
	});
	db8.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES ('g-twin', ?)`).run(twinPath);
	const twinList = createPlaylist(db8, 'Twin');
	addTrack(db8, twinList.id, (db8.prepare(`SELECT id FROM track WHERE title = 'one twin'`).get() as { id: string }).id);
	const u = join(dir, 'plain-twins');
	await syncStick(db8, u, sel(first, twinList.id), quiet);
	const uBefore = shas(u, 'Contents');
	loseRecord(u);
	const ru = await syncStick(db8, u, sel(twinList.id, first), quiet);
	assert(ru.ok && Object.keys(uBefore).length === 3 && JSON.stringify(shas(u, 'Contents')) === JSON.stringify(uBefore), `songs sharing a name each find their own copy again (${songsOn(u)})`);
}
const full = await syncStick(db, join(dir, 'empty'), both, { ...quiet, freeBytes: () => 0 });
assert(!full.ok && full.problem.kind === 'no-space', 'refuses without space');
if (failures) process.exit(1);
