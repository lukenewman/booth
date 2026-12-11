// Bringing a player's edits home from a Booth stick (BOO-212): a track changed
// only on the player becomes your edits, on Booth's decoded-audio clock. Cue
// times lose the file's shift (never below zero), colours a player left alone
// keep Booth's exact colour, names and pads D–H survive, and the grid the
// player showed is saved as your grid edit (pinned when cues came back, never
// over a variable-tempo grid). Everything is saved in one transaction, as
// 'player' cues that count as yours. In-memory library, no audio.
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const dir = mkdtempSync(join(tmpdir(), 'booth-bringback-'));
process.env.BOOTH_ANALYSIS_PATH = join(dir, 'analysis');
mkdirSync(join(dir, 'analysis'), { recursive: true });
const { runMigrations } = await import('../src/lib/server/db/migrate');
const { collate } = await import('../src/lib/server/library/collate');
const { saveAnalysis, waveformPath } = await import('../src/lib/server/analysis/store');
const { waveforms, encodeWaveforms } = await import('../src/lib/server/analysis/waveform');
const { saveBoothCues, boothCueRowsFor } = await import('../src/lib/server/grid/cues');
const { saveGridEdit, clearGridEdit, gridEditFor } = await import('../src/lib/server/grid/edits');
const { deckTrack } = await import('../src/lib/server/deck/deckData');
const { yourEdits } = await import('../src/lib/server/stick/wrote');
const { playerVersion, saveBroughtBack } = await import('../src/lib/server/stick/bringBack');
type RBT = import('../src/lib/server/stick/readback').ReadBackTrack;
type SC = import('../src/lib/server/stick/stickAnalysis').StickCue;
type SG = import('../src/lib/server/stick/stickAnalysis').StickGrid;

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const path = join(dir, 'one.mp3');
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Tones', artist: 'Synth', year: 2024 }],
	tracks: [{ externalId: 'f-one', title: 'one', artist: 'Synth', album: 'Tones', position: '1', filePath: path, releaseExternalId: 'alb', durationMs: 8000 }],
});
writeFileSync(path, 'x');
db.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES (?, ?)`).run('f-one', path);
const ew = waveforms(new Float32Array(22050 * 8).map((_, i) => Math.sin(i / 9) * 0.6), 22050);
writeFileSync(waveformPath('f-one') + '.tmp', encodeWaveforms(ew));
// Shift 26 ms: stick time = decoded time + 26.
saveAnalysis(db, 'f-one', { size: 1, mtimeMs: 1 }, { status: 'ok', durationMs: 8000, grid: { periodMs: 500, offsetMs: 250, barPhase: 0, shiftMs: 26 }, bpm: 120, waveforms: ew }, waveformPath('f-one') + '.tmp');
const trackId = (db.prepare(`SELECT id FROM track`).get() as { id: string }).id;
const file = { id: 'f-one', fingerprint: null };
const lib = { trackId, path };

// Booth's set: a green pad A and a pad B with no colour (decoded clock).
saveBoothCues(db, file, [
	{ ms: 1000, num: 0, name: '', rgb: [40, 226, 20] },
	{ ms: 2000, num: 1, name: '', rgb: null },
]);
const hot = (num: number, ms: number, colour = 0, name = ''): SC => ({ num, ms, endMs: null, name, colour });
const boothOut = [hot(0, 1026), hot(1, 2026)];
const grid = (over: Partial<SG> = {}): SG => ({ tempoCenti: 12000, firstBeatMs: 276, firstBeatInBar: 1, offsetMs: 0, variable: false, ...over });
const rbt = (cues: SC[], g: SG | null = grid(), wroteCues = boothOut, wroteGrid: SG | null = grid()): RBT => ({
	fileId: 'f-one',
	usbPath: '/Contents/Synth/Tones/one.mp3',
	case: 'player',
	stick: { cues, grid: g, listsDisagree: false },
	wrote: { cues: wroteCues, grid: wroteGrid, mine: { cues: null, grid: null } },
	listsChanged: false,
	guarded: false,
	hold: null,
	boothNow: null,
});
const KEY = 'booth:2:x:s26.0';
const cueAt = (b: ReturnType<typeof playerVersion>, num: number) => b.cues?.find((c) => c.num === num);

// cues onto the decoded clock
const loopBack = playerVersion(db, rbt([hot(0, 1526), { num: -1, ms: 8026, endMs: 10026, name: '', colour: null }]), lib, KEY);
assert(cueAt(loopBack, 0)?.ms === 1500, `a cue at 1526 on the stick comes back at 1500 (${cueAt(loopBack, 0)?.ms})`);
assert(cueAt(loopBack, -1)?.ms === 8000 && cueAt(loopBack, -1)?.end === 10000, 'a loop 8026–10026 comes back 8000–10000');
assert(cueAt(loopBack, -1)?.rgb === null, 'memory cues have no colour');

// before the shift (Review Focus 2)
const early = playerVersion(db, rbt([hot(0, 10), hot(1, 2026)]), lib, KEY);
assert(cueAt(early, 0)?.ms === 0 && cueAt(early, 1)?.ms === 2000, 'a cue before the shift comes back at 0, and the rest still come back');

// colours (Review Focus 3)
const col = playerVersion(db, rbt([hot(0, 1026), hot(1, 2026), hot(2, 3026), hot(3, 4026, 0x2a)]), lib, KEY);
assert(JSON.stringify(cueAt(col, 0)?.rgb) === '[40,226,20]', `green left alone stays green (${JSON.stringify(cueAt(col, 0)?.rgb)})`);
assert(cueAt(col, 1)?.rgb === null, 'no colour left alone stays none');
assert(cueAt(col, 2)?.rgb === null, 'a new cue with code 0 comes in with no colour');
assert(JSON.stringify(cueAt(col, 3)?.rgb) === '[230,40,40]', 'a palette code comes in as its colour');

// names and pads D–H
const named = playerVersion(db, rbt([...boothOut, hot(4, 5026, 0, 'drop')]), lib, KEY);
assert(cueAt(named, 4)?.name === 'drop', 'pad E keeps its name');

// pinning
const pin = playerVersion(db, rbt([...boothOut, hot(2, 3026)]), lib, KEY);
assert(JSON.stringify(pin.grid?.spec) === JSON.stringify({ tempoCenti: 12000, firstBeatMs: 250, firstBeatInBar: 1 }) && pin.grid?.kind === 'confirmed' && pin.grid.base === 'booth', `pin, not nudged (${JSON.stringify(pin.grid)})`);
const pinNudged = playerVersion(db, rbt([...boothOut, hot(2, 3026)], grid({ offsetMs: -168 })), lib, KEY);
assert(pinNudged.grid?.spec.firstBeatMs === 82 && pinNudged.grid.kind === 'edited', `pin, nudged (${JSON.stringify(pinNudged.grid)})`);
const pinRb = playerVersion(db, rbt([...boothOut, hot(2, 3026)]), lib, 'rekordbox:/x:1');
assert(pinRb.grid?.base === 'rekordbox', 'pin, from rekordbox');
const nudgeOnly = playerVersion(db, rbt(boothOut, grid({ offsetMs: -168 })), lib, KEY);
assert(nudgeOnly.cues === null && nudgeOnly.grid?.kind === 'edited' && nudgeOnly.grid.spec.firstBeatMs === 82, 'nudge only: no cues, grid saved');
const varGrid = playerVersion(db, rbt([...boothOut, hot(2, 3026)], grid({ variable: true })), lib, KEY);
assert(varGrid.grid === null && varGrid.notPinned, 'variable grid: not pinned');
assert(!pin.notPinned, 'a constant grid is pinned');
const noGrid = playerVersion(db, rbt([...boothOut, hot(2, 3026)], null, boothOut, null), lib, KEY);
assert(noGrid.grid === null && !!noGrid.cues, 'a stick with no grid brings cues back unpinned');

// your grid edit is kept when only cues changed
saveGridEdit(db, file, { tempoCenti: 12000, firstBeatMs: 250, firstBeatInBar: 1 }, 'edited', 'booth');
const keptEdit = playerVersion(db, rbt([...boothOut, hot(2, 3026)]), lib, KEY);
assert(keptEdit.grid === null && !!keptEdit.cues, 'your grid edit is kept when only cues changed');
clearGridEdit(db, file);

// one transaction
const before = JSON.stringify(boothCueRowsFor(db, [file]).get('f-one'));
let threw = false;
try {
	saveBroughtBack(db, [pin, { ...pin, fileId: 'f-missing' }]);
} catch {
	threw = true;
}
assert(threw && JSON.stringify(boothCueRowsFor(db, [file]).get('f-one')) === before && gridEditFor(db, file) === null, "a failing entry saves nothing, not even the ones before it");

// saved as yours
const ids = saveBroughtBack(db, [pin]);
const row = boothCueRowsFor(db, [file]).get('f-one');
assert(row?.origin === 'player' && row.cues.length === 3, `saved as 'player' cues (${row?.origin})`);
assert(yourEdits(db, 'f-one').cues !== null && yourEdits(db, 'f-one').grid !== null, 'they count as your edits');
assert(JSON.stringify(ids) === JSON.stringify([trackId]), 'returns the tracks whose tags need rewriting');
const deck = deckTrack(db, trackId)!;
assert(deck.cueSource === 'player', `the deck says set on a player (${deck.cueSource})`);
assert(deck.grid?.source === 'edit' && deck.prep?.ready === true, 'the track reads as ready (pinned grid plus cues)');

// whole: the player's version replaces yours entirely (the choose screen's player pick)
saveBoothCues(db, file, [{ ms: 6000, num: 0, name: '', rgb: null }]);
saveGridEdit(db, file, { tempoCenti: 12000, firstBeatMs: 240, firstBeatInBar: 1 }, 'edited', 'booth');
const whole = playerVersion(db, rbt(boothOut), lib, KEY, { whole: true });
assert(whole.cues?.length === 2 && cueAt(whole, 0)?.ms === 1000 && cueAt(whole, 1)?.ms === 2000, `whole: the stick's cues only, on the decoded clock (${JSON.stringify(whole.cues)})`);
assert(whole.grid?.kind === 'confirmed' && whole.grid.spec.firstBeatMs === 250 && !whole.clearGrid, `whole: the stick's grid, confirmed (${JSON.stringify(whole.grid)})`);
const wholeVar = playerVersion(db, rbt(boothOut, grid({ variable: true })), lib, KEY, { whole: true });
assert(wholeVar.grid === null && wholeVar.clearGrid === true && wholeVar.notPinned, `whole, variable grid: your grid edit is cleared, not pinned (${JSON.stringify(wholeVar)})`);
saveBroughtBack(db, [wholeVar]);
assert(gridEditFor(db, file) === null && boothCueRowsFor(db, [file]).get('f-one')?.origin === 'player', 'whole, variable grid: saved with no grid edit, player cues');
const noPrint = { ...rbt(boothOut), wrote: null };
let wholeThrew = false;
let wholeNoPrint: ReturnType<typeof playerVersion> | null = null;
try {
	wholeNoPrint = playerVersion(db, noPrint, lib, KEY, { whole: true });
} catch {
	wholeThrew = true;
}
assert(!wholeThrew && wholeNoPrint?.cues?.length === 2, 'whole without a fingerprint: no throw, the stick\'s cues');

// --- Inside the sync: a scratch stick (needs ffmpeg). Track one in one playlist, two in another; three joins later.
const { addTrack, createPlaylist, removeTrack } = await import('../src/lib/server/library/playlists');
const { syncStick } = await import('../src/lib/server/stick/engine');
const { readRecord } = await import('../src/lib/server/stick/record');
const { readBack } = await import('../src/lib/server/stick/readback');
const { readStickTrack } = await import('../src/lib/server/stick/stickAnalysis');
const { readCues, withCues } = await import('../src/lib/server/cdj/cues');
const { readSections } = await import('../src/lib/server/cdj/anlz');
const { readTrackFiles } = await import('../src/lib/server/cdj/pdbRead');
const { buildDatabase, Table } = await import('../src/lib/server/cdj/pdb');
const { existsSync, readFileSync } = await import('node:fs');
type Cue = import('../src/lib/server/cdj/cues').Cue;

const edb = new Database(':memory:');
edb.exec('PRAGMA foreign_keys = ON');
runMigrations(edb);
const elib = join(dir, 'elib');
mkdirSync(elib);
const names = ['one', 'two', 'three'];
for (const [i, k] of names.entries()) {
	Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=${300 + i * 100}:duration=8`, '-metadata', `title=${k}`, '-c:a', 'libmp3lame', '-b:a', '128k', join(elib, `${k}.mp3`)]);
}
collate(edb, 'local', {
	releases: [{ externalId: 'alb', title: 'Tones', artist: 'Synth', year: 2024 }],
	tracks: names.map((k, i) => ({ externalId: `e-${k}`, title: k, artist: 'Synth', album: 'Tones', position: String(i + 1), filePath: join(elib, `${k}.mp3`), releaseExternalId: 'alb', durationMs: 8000 })),
});
for (const k of names) {
	edb.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES (?, ?)`).run(`e-${k}`, join(elib, `${k}.mp3`));
	writeFileSync(waveformPath(`e-${k}`) + '.tmp', encodeWaveforms(ew));
	saveAnalysis(edb, `e-${k}`, { size: 1, mtimeMs: 1 }, { status: 'ok', durationMs: 8000, grid: { periodMs: 500, offsetMs: 250, barPhase: 0, shiftMs: 0 }, bpm: 120, waveforms: ew }, waveformPath(`e-${k}`) + '.tmp');
}
const tid = Object.fromEntries((edb.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
const p1 = createPlaylist(edb, 'One');
const p2 = createPlaylist(edb, 'Two');
addTrack(edb, p1.id, tid.one);
addTrack(edb, p2.id, tid.two);
const sel = { folderIds: [], playlistIds: [p1.id, p2.id] };
const stick = join(dir, 'stick');
mkdirSync(stick, { recursive: true });
const ef = (k: string) => ({ id: `e-${k}`, fingerprint: null });
const edited: string[][] = [];
const opts = { rekordboxRunning: () => false, freeBytes: () => 1e12, onEdited: (ids: string[]) => edited.push(ids) };
const sync = async (extra: Record<string, unknown> = {}) => {
	const r = await syncStick(edb, stick, sel, { ...opts, ...extra });
	if (!r.ok) throw new Error(JSON.stringify(r));
	return r;
};
const rec = (fileId: string) => readRecord(stick)!.tracks.find((t) => t.fileId === fileId)!;
const anlzPath = (fileId: string, ext: string) => join(stick, rec(fileId).anlz.folder, `${rec(fileId).anlz.stem}.${ext}`);
const filesOf = (fileId: string) => ({ dat: readFileSync(anlzPath(fileId, 'DAT')), ext: readFileSync(anlzPath(fileId, 'EXT')) });
const putFiles = (fileId: string, f: { dat: Uint8Array; ext: Uint8Array }) => (writeFileSync(anlzPath(fileId, 'DAT'), f.dat), writeFileSync(anlzPath(fileId, 'EXT'), f.ext));
const playerCues = (fileId: string, change: (c: Cue[]) => Cue[]) => {
	const f = filesOf(fileId);
	const cues = change(readCues(f.ext));
	putFiles(fileId, { dat: withCues(f.dat, 'DAT', cues, 120), ext: withCues(f.ext, 'EXT', cues, 120) });
};
const playerNudge = (fileId: string) => {
	const f = filesOf(fileId);
	const dat = new Uint8Array(f.dat);
	const q = readSections(dat).sections.find((x) => x.tag === 'PQTZ')!;
	new DataView(dat.buffer).setUint32(q.bytes.byteOffset - dat.byteOffset + 16, 0x0008ff58);
	putFiles(fileId, { dat, ext: f.ext });
};
const readNow = (fileId: string) => readBack(edb, stick, readRecord(stick)!).tracks.find((t) => t.fileId === fileId);
const empty = (r: Awaited<ReturnType<typeof sync>>) => Object.values(r.fromPlayers).every((v) => v.length === 0);

const first = await sync();
assert(first.copied === 2 && empty(first), 'first sync: nothing from the players');
await sync();

// player cues come home
const keyBefore = rec('e-one').analysisKey;
playerCues('e-one', (c) => [...c, { start: 3, num: 1, name: '' }]);
const s1 = await sync();
const oneSet = boothCueRowsFor(edb, [ef('one')]).get('e-one');
assert(oneSet?.origin === 'player' && oneSet.cues.some((c) => c.num === 1 && c.ms === 3000), `player cues come home as yours (${JSON.stringify(oneSet)})`);
assert(gridEditFor(edb, ef('one'))?.kind === 'confirmed', 'and the grid is pinned');
assert(s1.fromPlayers.cues.length === 1 && s1.fromPlayers.cues[0].trackId === tid.one && s1.fromPlayers.cues[0].label === 'Synth — one', `the summary names it (${JSON.stringify(s1.fromPlayers)})`);
assert(s1.fromPlayers.grids.length === 0, 'a pin without a nudge is not counted as a grid from the players');
assert(rec('e-one').analysisKey !== keyBefore, 'its stick files were rewritten in Booth\'s form');
const settledOne = readNow('e-one');
assert(settledOne?.case === 'same' && settledOne.wrote?.mine.cues !== null, `reading the stick back now: same, with your cues fingerprinted (${settledOne?.case})`);
assert(JSON.stringify(edited) === JSON.stringify([[tid.one]]), `tags: onEdited called once with the track (${JSON.stringify(edited)})`);

// nudge comes home
playerNudge('e-two');
const firstBeatBefore = readStickTrack(stick, rec('e-two').anlz);
const s2 = await sync();
assert(gridEditFor(edb, ef('two'))?.kind === 'edited' && s2.fromPlayers.grids.some((g) => g.trackId === tid.two), 'a nudge comes home as an edited grid, named in the summary');
const twoAfter = readStickTrack(stick, rec('e-two').anlz);
assert(
	twoAfter.ok && firstBeatBefore.ok && twoAfter.analysis.grid?.offsetMs === 0 && Math.abs(twoAfter.analysis.grid.firstBeatMs - (firstBeatBefore.analysis.grid!.firstBeatMs - 168)) <= 1,
	`rewritten with the beats moved and the nudge back at 0 (${JSON.stringify(twoAfter.ok && twoAfter.analysis.grid)})`,
);

// both is held
playerCues('e-two', (c) => [...c, { start: 5, num: 2, name: '' }]);
saveBoothCues(edb, ef('two'), [{ ms: 6000, num: 0, name: '', rgb: null }]);
const twoBytes = filesOf('e-two');
const twoRec = JSON.stringify(rec('e-two'));
const s3 = await sync();
assert(boothCueRowsFor(edb, [ef('two')]).get('e-two')?.origin === 'mine', 'both: your cue set stays yours');
const twoBytesAfter = filesOf('e-two');
assert(Buffer.compare(twoBytes.dat, twoBytesAfter.dat) === 0 && Buffer.compare(twoBytes.ext, twoBytesAfter.ext) === 0, "both: the stick's files are untouched");
assert(JSON.stringify(rec('e-two')) === twoRec, 'both: the record entry is carried over as it was');
assert(s3.fromPlayers.held.some((h) => h.trackId === tid.two && h.reason === 'both'), 'both: named as held');

// held while leaving the selection (Review Focus 4)
const twoUsb = rec('e-two').usbPath;
const s4 = await syncStick(edb, stick, { folderIds: [], playlistIds: [p1.id] }, opts);
assert(s4.ok && existsSync(join(stick, twoUsb)) && existsSync(anlzPath('e-two', 'DAT')), 'a held track leaving the selection stays on the stick');
assert(JSON.stringify(rec('e-two')) === twoRec, 'and in the record, as it was');
assert(!readTrackFiles(readFileSync(join(stick, 'PIONEER/rekordbox/export.pdb'))).some((t) => t.filePath === twoUsb), "and out of the player's database");
assert(readNow('e-two')?.case === 'both', 'the next read-back still finds it both');
// put it level again: Booth's version wins for now
saveBoothCues(edb, ef('two'), [{ ms: 6000, num: 0, name: '', rgb: null }]);
putFiles('e-two', twoBytes);
playerCues('e-two', (c) => c.filter((x) => x.start !== 5));

// stopped after the save (Review Focus 1)
playerCues('e-one', (c) => [...c, { start: 4, num: 2, name: '' }]);
addTrack(edb, p1.id, tid.three);
const ac = new AbortController();
const stopped = await syncStick(edb, stick, sel, { ...opts, signal: ac.signal, onProgress: (p) => p.phase === 'copying' && ac.abort() });
assert(!stopped.ok && stopped.problem.kind === 'cancelled', 'sync stopped while copying');
assert(!!boothCueRowsFor(edb, [ef('one')]).get('e-one')?.cues.some((c) => c.num === 2 && c.ms === 4000), 'the player version was already saved');
const s5 = await sync();
assert(s5.fromPlayers.held.length === 0, `the next sync reads it as settled and holds nothing (${JSON.stringify(s5.fromPlayers.held)})`);
assert(readNow('e-one')?.case === 'same', 'and writes it back');

// guard forces a rewrite (Review Focus 5)
saveBoothCues(edb, ef('three'), [{ ms: 1000, num: 0, name: 'a', rgb: [230, 40, 40] }, { ms: 5000, num: 4, name: 'drop', rgb: null }]);
await sync();
const threeSet = JSON.stringify(boothCueRowsFor(edb, [ef('three')]).get('e-three'));
playerCues('e-three', (c) => c.filter((x) => x.num !== 4));
const s6 = await sync();
assert(JSON.stringify(boothCueRowsFor(edb, [ef('three')]).get('e-three')) === threeSet && empty(s6), 'guard: nothing saved to the library');
assert(readCues(filesOf('e-three').ext).some((c) => c.num === 4 && c.name === 'drop'), 'guard: the files are rewritten and hold pad E again');

// a section Booth can't read: held whatever else changed, files and record untouched, named in the summary (step 4)
playerCues('e-three', (c) => [...c, { start: 2, num: 1, name: '' }]);
{
	const f = filesOf('e-three');
	const ext = new Uint8Array(f.ext.length + 12);
	ext.set(f.ext);
	ext.set([0x50, 0x53, 0x53, 0x49], f.ext.length); // PSSI
	new DataView(ext.buffer).setUint32(f.ext.length + 4, 12);
	new DataView(ext.buffer).setUint32(f.ext.length + 8, 12);
	new DataView(ext.buffer).setUint32(8, ext.length);
	putFiles('e-three', { dat: f.dat, ext });
}
const threeBytes = filesOf('e-three');
const threeRec = JSON.stringify(rec('e-three'));
const threeSetBefore = JSON.stringify(boothCueRowsFor(edb, [ef('three')]).get('e-three'));
const sU = await sync();
assert(sU.fromPlayers.held.some((h) => h.trackId === tid.three && h.reason === 'unknown-sections'), `unknown section: named as held (${JSON.stringify(sU.fromPlayers.held)})`);
assert(JSON.stringify(boothCueRowsFor(edb, [ef('three')]).get('e-three')) === threeSetBefore && !sU.fromPlayers.cues.some((c) => c.trackId === tid.three), "unknown section: the player's cues aren't brought back yet");
const threeAfter = filesOf('e-three');
assert(Buffer.compare(threeBytes.dat, threeAfter.dat) === 0 && Buffer.compare(threeBytes.ext, threeAfter.ext) === 0 && JSON.stringify(rec('e-three')) === threeRec, "unknown section: the stick's files and record entry untouched");
putFiles('e-three', filesOf('e-three'));
rmSync(anlzPath('e-three', 'EXT'));
await sync(); // written fresh in Booth's form
playerCues('e-three', (c) => c);

// unreadable named, not held
rmSync(anlzPath('e-three', 'EXT'));
const s7 = await sync();
assert(s7.fromPlayers.unreadable.some((u) => u.label === 'Synth — three' && u.reason === 'no-ext') && s7.fromPlayers.held.length === 0, `unreadable: named, not held (${JSON.stringify(s7.fromPlayers)})`);
assert(existsSync(anlzPath('e-three', 'EXT')), 'unreadable: the sync writes it fresh');

// --- The choose screen (step 3): tracks changed on both sides wait for a pick.
type Row = import('../src/lib/server/stick/engine').ChoiceRow;
const { writeRecord } = await import('../src/lib/server/stick/record');
const { renameSync } = await import('node:fs');
const makeBoth = (boothMs: number, playerCue: Cue) => {
	playerCues('e-two', (c) => [...c, playerCue]);
	saveBoothCues(edb, ef('two'), [{ ms: boothMs, num: 0, name: '', rgb: null }]);
};
const stickSet = (fileId: string) => JSON.stringify(readCues(filesOf(fileId).ext).map((c) => [c.num, Math.round(c.start * 1000)]).sort());
const libSet = (fileId: string) => JSON.stringify((boothCueRowsFor(edb, [ef(fileId.slice(2))]).get(fileId)?.cues ?? []).map((c) => [c.num, Math.round(c.ms)]).sort());

// choose sees both; the player's pick wins wholly
makeBoth(6100, { start: 5, num: 2, name: '' });
const playerSet = stickSet('e-two');
const seen: Row[][] = [];
const c1 = await sync({ choose: async (rows: Row[]) => (seen.push(rows), { 'e-two': 'player' }) });
const row1 = seen[0]?.[0];
assert(seen.length === 1 && seen[0].length === 1 && row1.reason === 'both' && row1.trackId === tid.two && row1.label === 'Synth — two', `choose: called once with the one row (${JSON.stringify(seen.map((r) => r.map((x) => [x.fileId, x.reason])))})`);
assert(!!row1?.booth && JSON.stringify(row1.booth) !== JSON.stringify(row1.player), "choose: the row carries Booth's version and the player's, and they differ");
const twoPicked = boothCueRowsFor(edb, [ef('two')]).get('e-two');
assert(twoPicked?.origin === 'player' && libSet('e-two') === playerSet, `player's pick: the stick's whole set replaces yours (${libSet('e-two')} vs ${playerSet})`);
assert(c1.fromPlayers.cues.some((n) => n.trackId === tid.two) && c1.fromPlayers.held.length === 0, `player's pick: named as brought back, nothing held (${JSON.stringify(c1.fromPlayers)})`);
assert(readNow('e-two')?.case === 'same', "player's pick: written back, reads same");

// Booth's pick wins
makeBoth(6200, { start: 7, num: 3, name: '' });
const c2 = await sync({ choose: async () => ({ 'e-two': 'booth' }) });
const twoBooth = boothCueRowsFor(edb, [ef('two')]).get('e-two');
assert(twoBooth?.origin === 'mine' && libSet('e-two') === JSON.stringify([[0, 6200]]), `Booth's pick: your set stays (${libSet('e-two')})`);
assert(stickSet('e-two') === JSON.stringify([[0, 6200]]), `Booth's pick: the stick holds your set (${stickSet('e-two')})`);
assert(c2.fromPlayers.held.length === 0 && !c2.fromPlayers.cues.some((n) => n.trackId === tid.two), "Booth's pick: nothing held, nothing brought back");

// stop saves nothing (Review Focus 2)
playerCues('e-one', (c) => [...c, { start: 7, num: 3, name: '' }]);
makeBoth(6300, { start: 5, num: 2, name: '' });
const oneLibBefore = JSON.stringify(boothCueRowsFor(edb, [ef('one')]).get('e-one'));
const bytesOne = filesOf('e-one');
const bytesTwo = filesOf('e-two');
const recBefore = JSON.stringify(readRecord(stick));
const stop = await syncStick(edb, stick, sel, { ...opts, choose: async () => null });
assert(!stop.ok && stop.problem.kind === 'cancelled', 'stop at the choose screen: cancelled');
assert(JSON.stringify(boothCueRowsFor(edb, [ef('one')]).get('e-one')) === oneLibBefore, 'stop: a player-only track is not saved');
const same = (a: { dat: Uint8Array; ext: Uint8Array }, b: { dat: Uint8Array; ext: Uint8Array }) => Buffer.compare(a.dat, b.dat) === 0 && Buffer.compare(a.ext, b.ext) === 0;
assert(same(filesOf('e-one'), bytesOne) && same(filesOf('e-two'), bytesTwo) && JSON.stringify(readRecord(stick)) === recBefore, 'stop: the stick is untouched');
const c3 = await sync();
assert(c3.fromPlayers.cues.some((n) => n.trackId === tid.one) && c3.fromPlayers.held.some((h) => h.trackId === tid.two && h.reason === 'both'), 'the next sync without choose brings the player-only track back and holds the other');

// a player-only track edited while the screen waits isn't overwritten: it's asked about next time
playerCues('e-one', (c) => [...c, { start: 7.5, num: 4, name: '' }]);
makeBoth(6350, { start: 6, num: 3, name: '' });
const cw = await sync({
	choose: async () => {
		saveBoothCues(edb, ef('one'), [{ ms: 1234, num: 0, name: '', rgb: null }]);
		return { 'e-two': 'booth' };
	},
});
assert(libSet('e-one') === JSON.stringify([[0, 1234]]) && boothCueRowsFor(edb, [ef('one')]).get('e-one')?.origin === 'mine', `a player-only track edited while waiting keeps your edit (${libSet('e-one')})`);
assert(cw.fromPlayers.held.some((h) => h.trackId === tid.one && h.reason === 'both'), 'and is held as changed on both sides');
await sync({ choose: async () => ({ 'e-one': 'player' }) });
makeBoth(6360, { start: 5, num: 2, name: '' });
await sync({ choose: async () => ({ 'e-two': 'player' }) });

// edit while waiting (Review Focus 3)
const playerSet2 = stickSet('e-two');
await sync({
	choose: async () => {
		saveBoothCues(edb, ef('two'), [{ ms: 6400, num: 0, name: '', rgb: null }]);
		return { 'e-two': 'player' };
	},
});
assert(boothCueRowsFor(edb, [ef('two')]).get('e-two')?.origin === 'player' && libSet('e-two') === playerSet2, `an edit made while the screen waits is replaced by the player's pick (${libSet('e-two')})`);

// can't build Booth's (Review Focus 4): an older record and no analysis to build from
playerCues('e-two', (c) => [...c, { start: 7, num: 3, name: '' }]);
const playerSet3 = stickSet('e-two');
const recOld = readRecord(stick)!;
delete recOld.tracks.find((t) => t.fileId === 'e-two')!.wrote;
writeRecord(stick, recOld);
const twoWave = waveformPath('e-two');
renameSync(twoWave, `${twoWave}.away`);
// Booth's pick on a row Booth can't build: nothing to write, so the track stays as it is
const bytesCant = filesOf('e-two');
const cb = await syncStick(edb, stick, sel, { ...opts, choose: async () => ({ 'e-two': 'booth' }) });
assert(cb.ok && cb.fromPlayers.held.some((h) => h.trackId === tid.two) && same(filesOf('e-two'), bytesCant), "can't build, Booth's pick: held, the stick's files untouched");
const seen4: Row[][] = [];
let threw4: unknown = null;
try {
	await syncStick(edb, stick, sel, { ...opts, choose: async (rows: Row[]) => (seen4.push(rows), { 'e-two': 'player' }) });
} catch (e) {
	threw4 = e;
}
renameSync(`${twoWave}.away`, twoWave);
assert(seen4[0]?.[0]?.reason === 'unknown' && seen4[0][0].booth === null, `can't build: the row has no Booth version (${JSON.stringify(seen4[0]?.map((r) => [r.reason, !!r.booth]))})`);
assert(!threw4 && libSet('e-two') === playerSet3, `can't build: the player's pick saves the stick's cues (${threw4})`);
assert(same(filesOf('e-two'), bytesCant), "can't build, player's pick: the stick keeps its files (Booth can't write them)");
await sync();

// leaving the selection (Review Focus 5)
makeBoth(6500, { start: 5.5, num: 4, name: '' });
const playerSet4 = stickSet('e-two');
const twoUsbNow = rec('e-two').usbPath;
const leave = await syncStick(edb, stick, { folderIds: [], playlistIds: [p1.id] }, { ...opts, choose: async () => ({ 'e-two': 'player' }) });
assert(leave.ok && libSet('e-two') === playerSet4, "leaving the selection: the player's pick is saved");
assert(!existsSync(join(stick, twoUsbNow)) && !readRecord(stick)!.tracks.some((t) => t.fileId === 'e-two'), 'and the track leaves the stick and the record');

// takeover: no read-back
playerCues('e-one', (c) => [...c, { start: 6, num: 3, name: '' }]);
const oneBefore = JSON.stringify(boothCueRowsFor(edb, [ef('one')]).get('e-one'));
writeFileSync(join(stick, 'PIONEER/rekordbox/export.pdb'), buildDatabase(Object.values(Table).map((type) => ({ type, rows: [] }))));
const s8 = await sync({ confirmTakeover: true });
assert(empty(s8) && JSON.stringify(boothCueRowsFor(edb, [ef('one')]).get('e-one')) === oneBefore, 'takeover: no read-back, nothing saved');
assert(edited.length >= 3, `onEdited called once per sync that brought something back (${edited.length})`);

rmSync(dir, { recursive: true, force: true });
if (failures) process.exit(1);
