// The sync engine end to end on a scratch "stick" folder: first sync, a sync
// with nothing to do, dropping a playlist, the player's history, a sync cut
// short, rekordbox checks and takeover, and running out of space.
// Needs ffmpeg; also runs scripts/cdj-validate.sh on the result.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
const { readHistory, historyEntryRow } = await import('../src/lib/server/cdj/pdbRead');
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
const lists = Bun.spawnSync([join(process.env.HOME!, '.cargo/bin/rekordcrate'), 'list-playlists', join(stick, 'PIONEER/rekordbox/export.pdb')]).stdout.toString();
assert(lists.includes('First') && lists.includes('Second'), 'playlists on the stick');

// 2. Nothing changed.
const mtimes = rec1.tracks.map((t) => statSync(join(stick, t.usbPath)).mtimeMs);
const r2 = await syncStick(db, stick, both, quiet);
assert(r2.ok && r2.copied === 0 && r2.kept === 3, 'second sync copies nothing');
assert(readRecord(stick)!.tracks.every((t, i) => statSync(join(stick, t.usbPath)).mtimeMs === mtimes[i]), 'audio untouched');
assert(JSON.stringify(readRecord(stick)!.tracks.map((t) => t.stickTrackId).sort()) === JSON.stringify(rec1.tracks.map((t) => t.stickTrackId).sort()), 'same track ids');

// 3. The player's history: one entry for a track that stays (beta), one for one that will go (alpha).
const idOf = (k: string) => readRecord(stick)!.tracks.find((t) => t.fileId === `f-${k}`)!.stickTrackId;
const pdbPath = join(stick, 'PIONEER/rekordbox/export.pdb');
const { readTableRows } = await import('../src/lib/server/cdj/pdbRead');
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
const { writeRecord } = await import('../src/lib/server/stick/record');
writeRecord(setUp, { version: 1, stickId: 'set-up', writtenAt: '', pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] });
const fresh = await syncStick(db, setUp, both, quiet);
assert(!fresh.ok && fresh.problem.kind === 'takeover-needed' && fresh.problem.reason === 'rekordbox-export', 'set up but never synced: the export is rekordbox\'s');
const freshOk = await syncStick(db, setUp, both, { ...quiet, confirmTakeover: true });
assert(freshOk.ok && readHistory(readFileSync(join(setUp, 'PIONEER/rekordbox/export.pdb'))).entries.length === 0, "rekordbox's history isn't carried into Booth's database");
const full = await syncStick(db, join(dir, 'empty'), both, { ...quiet, freeBytes: () => 0 });
assert(!full.ok && full.problem.kind === 'no-space', 'refuses without space');
if (failures) process.exit(1);
