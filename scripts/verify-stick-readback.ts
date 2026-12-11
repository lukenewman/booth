// Reading a Booth stick's analysis files back (BOO-212): one comparable set of
// cues and grid per track, order ignored, duplicates counted, the player's nudge
// kept; missing, half-written and one-sided files told apart from "no cues".
// Then, on a scratch stick synced by the engine (needs ffmpeg): the record keeps
// what Booth wrote and hashes of your edits, and works it out for older records.
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readSections } from '../src/lib/server/cdj/anlz';
import { buildAnalysisFiles, BUILT_SECTIONS } from '../src/lib/server/cdj/anlzBuild';
import { withCues, type Cue } from '../src/lib/server/cdj/cues';
import { waveforms } from '../src/lib/server/analysis/waveform';
import { readStickAnalysis, readStickTrack, sameAnalysis, samePlayerView } from '../src/lib/server/stick/stickAnalysis';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// --- Fixture: 32 beats at 120 BPM, the five cues from the cdj decoder test.
const rate = 22050;
const samples = Float32Array.from({ length: rate * 20 }, (_, i) => 0.5 * Math.sin(i / 3) * (i % 11025 < 2000 ? 1 : 0.1));
const w = waveforms(samples, rate);
const vbr = new Uint8Array(1604).fill(7);
const firstBeat = 250;
const beats = Array.from({ length: 32 }, (_, k) => ({ beatInBar: (k % 4) + 1, tempoCenti: 12000, timeMs: firstBeat + k * 500 }));
const base = buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats, waveforms: w, vbr });
const cuesIn: Cue[] = [
	{ start: 1.5, num: 0, name: 'in', rgb: [255, 0, 0] },
	{ start: 4, num: 2, name: '' },
	{ start: 6, num: 4, name: 'drop', rgb: [0, 0, 255] },
	{ start: 8, end: 10, num: -1, name: 'loop' },
	{ start: 12, num: -1, name: '' },
];
const filesWith = (cues: Cue[], from = base) => ({ dat: withCues(from.dat, 'DAT', cues, 120), ext: withCues(from.ext, 'EXT', cues, 120) });
const files = filesWith(cuesIn);
const a = readStickAnalysis(files);

// reads the .EXT
const padE = a.cues.find((c) => c.num === 4);
const loop = a.cues.find((c) => c.endMs !== null);
assert(a.cues.length === 5, `reads the .EXT: 5 cues (${a.cues.length})`);
assert(padE?.name === 'drop' && padE.colour !== null, 'pad E keeps its name and colour');
assert(loop?.endMs === 10000 && loop.ms === 8000, 'loop end read');
assert(a.cues.filter((c) => c.num < 0).every((c) => c.colour === null), 'memory cues have no colour');
assert(
	JSON.stringify(a.grid) === JSON.stringify({ tempoCenti: 12000, firstBeatMs: firstBeat, firstBeatInBar: 1, offsetMs: 0, variable: false }),
	`grid read (${JSON.stringify(a.grid)})`,
);
assert(a.listsDisagree === false, 'Booth-written lists agree');
assert(
	JSON.stringify(a.sections) === JSON.stringify(BUILT_SECTIONS) && a.twoEx === false,
	`the sections read are the ones the builder says it writes (${JSON.stringify(a.sections)})`,
);

/** A file with one more (empty) section on the end, as a player that writes something new might leave it. */
function withSection(file: Uint8Array, tag: string): Uint8Array {
	const out = new Uint8Array(file.length + 12);
	out.set(file);
	const v = new DataView(out.buffer);
	for (let k = 0; k < 4; k++) out[file.length + k] = tag.charCodeAt(k);
	v.setUint32(file.length + 4, 12);
	v.setUint32(file.length + 8, 12);
	v.setUint32(8, out.length);
	return out;
}
const pssi = readStickAnalysis({ dat: files.dat, ext: withSection(files.ext, 'PSSI') });
assert(pssi.sections.ext.includes('PSSI') && sameAnalysis(a, pssi), 'a section Booth does not read is listed, and changes no cue or grid');

// order ignored
assert(sameAnalysis(a, readStickAnalysis(filesWith([...cuesIn].reverse()))), 'order ignored');

// a duplicate counts (Review Focus 5)
const dup = readStickAnalysis(filesWith([...cuesIn, { start: 12, num: -1, name: '' }]));
assert(dup.cues.length === 6 && !sameAnalysis(a, dup), 'a duplicate memory cue counts as a change');
assert(sameAnalysis(dup, readStickAnalysis(filesWith([...cuesIn, { start: 12, num: -1, name: '' }]))), 'same duplicate list read twice is the same');

// nudge changes the grid
const nudgedDat = new Uint8Array(files.dat);
const pqtz = readSections(nudgedDat).sections.find((s) => s.tag === 'PQTZ')!;
new DataView(nudgedDat.buffer).setUint32(pqtz.bytes.byteOffset - nudgedDat.byteOffset + 16, 0x0008ff58);
const nudged = readStickAnalysis({ dat: nudgedDat, ext: files.ext });
assert(nudged.grid?.offsetMs === -168 && !sameAnalysis(a, nudged), 'a nudge changes the grid');

// the grid as the player shows it
const g = (firstBeatMs: number, offsetMs: number, firstBeatInBar = 1) => ({ cues: [], grid: { tempoCenti: 12000, firstBeatMs, firstBeatInBar, offsetMs, variable: false } });
assert(samePlayerView(g(250, -168), g(82, 0)), 'samePlayerView: first beat 250 nudged −168 shows as 82');
assert(samePlayerView(g(50, -168), g(382, 0, 2)), 'samePlayerView: a nudge before zero comes round one period, one beat on in the bar');
assert(!samePlayerView(g(50, -168), g(382, 0, 1)), 'samePlayerView: the bar position counts');
assert(samePlayerView(g(250, 0), g(251, 0)) && !samePlayerView(g(250, 0), g(252, 0)), 'samePlayerView: 1 ms apart matches, 2 ms does not');
assert(samePlayerView(g(0.4, 0), g(499.8, 0, 2)), 'samePlayerView: within 1 ms across the period boundary');
assert(!samePlayerView(a, { ...a, cues: a.cues.slice(1) }), 'samePlayerView: cues count');

// variable tempo
const varBeats = beats.map((b, k) => (k < 16 ? b : { ...b, tempoCenti: 12400 }));
const varFiles = filesWith(cuesIn, buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats: varBeats, waveforms: w, vbr }));
assert(readStickAnalysis(varFiles).grid?.variable === true, 'two tempos read as variable');

// no beats → no grid
const noBeats = filesWith(cuesIn, buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats: [], waveforms: w, vbr }));
assert(readStickAnalysis(noBeats).grid === null, 'no beats gives no grid');

// all cues removed (Review Focus 1)
const cleared = readStickAnalysis(filesWith([]));
assert(cleared.cues.length === 0 && !sameAnalysis(a, cleared), 'all cues removed reads as a change, not the same');

// only the .DAT changed (Review Focus 4)
const datOnly = readStickAnalysis({ dat: withCues(base.dat, 'DAT', [...cuesIn, { start: 14, num: 1, name: '' }], 120), ext: files.ext });
assert(datOnly.listsDisagree === true, 'a cue only in the .DAT flags the lists as disagreeing');
const datReordered = readStickAnalysis({ dat: withCues(base.dat, 'DAT', [...cuesIn].reverse(), 120), ext: files.ext });
assert(datReordered.listsDisagree === false, 'a reordered .DAT still agrees');

// missing / no-ext / cut short (Review Focus 2, 3)
const root = mkdtempSync(join(tmpdir(), 'booth-readback-'));
const slot = { folder: '/PIONEER/USBANLZ/P001/0000ABCD', stem: 'ANLZ0000' };
const slotDir = join(root, slot.folder);
mkdirSync(slotDir, { recursive: true });
const datPath = join(slotDir, `${slot.stem}.DAT`);
const extPath = join(slotDir, `${slot.stem}.EXT`);
writeFileSync(datPath, files.dat);
writeFileSync(extPath, files.ext);
const ok = readStickTrack(root, slot);
assert(ok.ok && sameAnalysis(ok.analysis, a), 'reads a track off the stick');
rmSync(datPath);
const noDat = readStickTrack(root, slot);
assert(!noDat.ok && noDat.reason === 'missing', 'no .DAT → missing');
writeFileSync(datPath, files.dat);
rmSync(extPath);
const noExt = readStickTrack(root, slot);
assert(!noExt.ok && noExt.reason === 'no-ext', 'no .EXT beside a good .DAT → no-ext, not a fallback');
writeFileSync(extPath, files.ext.subarray(0, Math.floor(files.ext.length / 2)));
const cut = readStickTrack(root, slot);
assert(!cut.ok && cut.reason === 'unreadable', '.EXT cut short → unreadable');
// cut exactly on a section boundary (the header still names the full length), or missing the cue/grid sections
const sectionsOf = (f: Uint8Array) => readSections(f).sections;
const extNoPco2 = sectionsOf(files.ext).find((x) => x.tag === 'PCO2')!;
const cutAt = extNoPco2.bytes.byteOffset - files.ext.byteOffset;
writeFileSync(extPath, files.ext.subarray(0, cutAt));
const boundary = readStickTrack(root, slot);
assert(!boundary.ok && boundary.reason === 'unreadable', '.EXT cut on a section boundary → unreadable, not "no cues"');
const rebuilt = (f: Uint8Array, drop: string[]) => {
	const { header, sections } = readSections(f);
	const parts = sections.filter((x) => !drop.includes(x.tag)).map((x) => x.bytes);
	const out = new Uint8Array(header.length + parts.reduce((n, x) => n + x.length, 0));
	out.set(header);
	new DataView(out.buffer).setUint32(8, out.length);
	let at = header.length;
	for (const x of parts) (out.set(x, at), (at += x.length));
	return out;
};
let threw = false;
try { readStickAnalysis({ dat: files.dat, ext: rebuilt(files.ext, ['PCO2']) }); } catch { threw = true; }
assert(threw, 'an .EXT without its cue lists will not decode');
threw = false;
try { readStickAnalysis({ dat: rebuilt(files.dat, ['PQTZ']), ext: files.ext }); } catch { threw = true; }
assert(threw, 'a .DAT without its grid will not decode');
threw = false;
try { readStickAnalysis({ dat: rebuilt(files.dat, ['PCOB']), ext: files.ext }); } catch { threw = true; }
assert(threw, 'a .DAT without its cue lists will not decode');
rmSync(root, { recursive: true, force: true });

// --- The engine: two analysed tracks in one playlist on a scratch stick.
const dir = mkdtempSync(join(tmpdir(), 'booth-readback-engine-'));
process.env.BOOTH_ANALYSIS_PATH = join(dir, 'analysis');
mkdirSync(join(dir, 'analysis'), { recursive: true });
const { runMigrations } = await import('../src/lib/server/db/migrate');
const { collate } = await import('../src/lib/server/library/collate');
const { addTrack, createPlaylist } = await import('../src/lib/server/library/playlists');
const { saveAnalysis, waveformPath } = await import('../src/lib/server/analysis/store');
const { encodeWaveforms } = await import('../src/lib/server/analysis/waveform');
const { syncStick } = await import('../src/lib/server/stick/engine');
const { readRecord, writeRecord } = await import('../src/lib/server/stick/record');
const { analysisFiles } = await import('../src/lib/server/stick/trackFiles');
const { saveBoothCues, boothCueRowsFor } = await import('../src/lib/server/grid/cues');
const { saveGridEdit } = await import('../src/lib/server/grid/edits');

const quiet = { rekordboxRunning: () => false, freeBytes: () => 1e12 };
const lib = join(dir, 'lib');
mkdirSync(lib);
const names = ['one', 'two'];
for (const [i, k] of names.entries()) {
	Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=${300 + i * 100}:duration=8`, '-metadata', `title=${k}`, '-c:a', 'libmp3lame', '-b:a', '128k', join(lib, `${k}.mp3`)]);
}
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Tones', artist: 'Synth', year: 2024 }],
	tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Synth', album: 'Tones', position: String(i + 1), filePath: join(lib, `${k}.mp3`), releaseExternalId: 'alb', durationMs: 8000 })),
});
const ew = waveforms(new Float32Array(22050 * 8).map((_, i) => Math.sin(i / 9) * 0.6), 22050);
for (const k of names) {
	db.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, join(lib, `${k}.mp3`));
	writeFileSync(waveformPath(`f-${k}`) + '.tmp', encodeWaveforms(ew));
	saveAnalysis(db, `f-${k}`, { size: 1, mtimeMs: 1 }, { status: 'ok', durationMs: 8000, grid: { periodMs: 500, offsetMs: 0, barPhase: 0, shiftMs: 0 }, bpm: 120, waveforms: ew }, waveformPath(`f-${k}`) + '.tmp');
}
const trackId = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
const pl = createPlaylist(db, 'Set');
for (const k of names) addTrack(db, pl.id, trackId[k]);
const sel = { folderIds: [], playlistIds: [pl.id] };
const stick = join(dir, 'stick');
mkdirSync(stick, { recursive: true });
const fileOne = { id: 'f-one', fingerprint: null };
const fileTwo = { id: 'f-two', fingerprint: null };
const trackOf = (fileId: string) => readRecord(stick)!.tracks.find((t) => t.fileId === fileId)!;
const stickFiles = (t: { anlz: { folder: string; stem: string } }) => ({
	dat: readFileSync(join(stick, t.anlz.folder, `${t.anlz.stem}.DAT`)),
	ext: readFileSync(join(stick, t.anlz.folder, `${t.anlz.stem}.EXT`)),
});
const matchesStick = (t: ReturnType<typeof trackOf>) => {
	const r = readStickTrack(stick, t.anlz);
	return !!t.wrote && r.ok && sameAnalysis(t.wrote, r.analysis);
};

// first sync records wrote
const s1 = await syncStick(db, stick, sel, quiet);
assert(s1.ok && s1.copied === 2, `first sync copies two tracks (${JSON.stringify(s1)})`);
const rec1 = readRecord(stick)!;
const analysed = rec1.tracks.filter((t) => t.analysisKey !== 'none');
assert(analysed.length === 2, 'both tracks carry analysis');
assert(analysed.every(matchesStick), 'first sync: every analysed track has wrote, equal to reading the stick back');
assert(analysed.every((t) => t.wrote!.mine.cues === null && t.wrote!.mine.grid === null), 'first sync: no edits of yours, no hashes');

// same files as before: the stick holds what analysisFiles builds (no behaviour change)
const t1 = trackOf('f-one');
const built = analysisFiles(db, { fileId: 'f-one', usbPath: t1.usbPath, analysisKey: t1.analysisKey, desired: { trackId: trackId.one, path: join(lib, 'one.mp3'), durationMs: 8000 } }, join(stick, t1.usbPath), new Map())!;
const onStick1 = stickFiles(t1);
assert(Buffer.compare(Buffer.from(built.dat), onStick1.dat) === 0 && Buffer.compare(Buffer.from(built.ext), onStick1.ext) === 0, 'the stick files are what analysisFiles builds');

// your edits are hashed
const twoBefore = JSON.stringify(trackOf('f-two').wrote);
saveBoothCues(db, fileOne, [{ ms: 1000, num: 0, name: '', rgb: null }]);
saveGridEdit(db, fileOne, { tempoCenti: 12000, firstBeatMs: 20, firstBeatInBar: 1 }, 'edited', 'booth');
const s2 = await syncStick(db, stick, sel, quiet);
assert(s2.ok && s2.reanalysed === 1, `edits rewrite one track (${JSON.stringify(s2)})`);
const one2 = trackOf('f-one');
assert(typeof one2.wrote?.mine.cues === 'string' && typeof one2.wrote?.mine.grid === 'string', 'your cue set and grid edit are hashed');
assert(one2.wrote!.cues.length === 1 && one2.wrote!.cues[0].num === 0 && matchesStick(one2), 'wrote holds the one hot cue, as on the stick');
assert(JSON.stringify(trackOf('f-two').wrote) === twoBefore, "the other track's wrote is kept as it was");

// not yours, not hashed
saveBoothCues(db, fileTwo, [{ ms: 2000, num: -1, name: '', rgb: null }], 'imported', 'k1');
const s3 = await syncStick(db, stick, sel, quiet);
const two3 = trackOf('f-two');
assert(s3.ok && two3.wrote?.mine.cues === null && two3.wrote.cues.length === 1 && matchesStick(two3), 'an imported cue set goes out but is not hashed as yours');

// older record worked out
const stripped = readRecord(stick)!;
const minesBefore = Object.fromEntries(stripped.tracks.map((t) => [t.fileId, JSON.stringify(t.wrote?.mine)]));
for (const t of stripped.tracks) delete t.wrote;
writeRecord(stick, stripped);
const bytesBefore = stripped.tracks.map((t) => stickFiles(t));
const s4 = await syncStick(db, stick, sel, quiet);
assert(s4.ok && s4.copied === 0 && s4.reanalysed === 0, 'nothing to do');
const rec4 = readRecord(stick)!;
assert(rec4.tracks.every(matchesStick), 'an older record gets wrote back, equal to reading the stick');
assert(rec4.tracks.every((t) => JSON.stringify(t.wrote!.mine) === minesBefore[t.fileId]), 'and the same edit hashes');
assert(
	stripped.tracks.every((t, i) => {
		const now = stickFiles(t);
		return Buffer.compare(now.dat, bytesBefore[i].dat) === 0 && Buffer.compare(now.ext, bytesBefore[i].ext) === 0;
	}),
	'working it out rewrites nothing on the stick',
);

// an edit saved while the sync works out an older record's fingerprint isn't recorded as on the stick
const midRec = readRecord(stick)!;
for (const t of midRec.tracks) delete t.wrote;
writeRecord(stick, midRec);
let edited = false;
const sMid = await syncStick(db, stick, sel, {
	...quiet,
	onProgress: (pr) => {
		if (pr.phase === 'analysis' && !edited) {
			edited = true;
			saveBoothCues(db, fileTwo, [{ ms: 2500, num: 3, name: '', rgb: null }]);
		}
	},
});
assert(sMid.ok && edited, 'sync ran while a cue was saved');
assert(trackOf('f-two').wrote === undefined, "a track edited mid-sync gets no fingerprint (the stick doesn't hold the edit)");
assert(matchesStick(trackOf('f-one')), 'the other track is still worked out');
saveBoothCues(db, fileTwo, [{ ms: 2000, num: -1, name: '', rgb: null }], 'imported', 'k1');
assert((await syncStick(db, stick, sel, quiet)).ok && matchesStick(trackOf('f-two')), 'the next sync writes it and records it');

// --- Read-back: the four cases, older records, unreadable files, takeover.
const { readBack } = await import('../src/lib/server/stick/readback');
const { readCues } = await import('../src/lib/server/cdj/cues');
const { deletePlaylist } = await import('../src/lib/server/library/playlists');
const { buildDatabase, Table } = await import('../src/lib/server/cdj/pdb');
type Rec = NonNullable<ReturnType<typeof readRecord>>;
const caseOf = (rb: ReturnType<typeof readBack>, fileId: string) => rb.tracks.find((t) => t.fileId === fileId)?.case;
const cases = (rb: ReturnType<typeof readBack>) => Object.fromEntries(rb.tracks.map((t) => [t.fileId, t.case]));
const writeStick = (t: { anlz: { folder: string; stem: string } }, files: { dat: Uint8Array; ext: Uint8Array }) => {
	writeFileSync(join(stick, t.anlz.folder, `${t.anlz.stem}.DAT`), files.dat);
	writeFileSync(join(stick, t.anlz.folder, `${t.anlz.stem}.EXT`), files.ext);
};
const rewriteCues = (fileId: string, change: (cues: Cue[]) => Cue[]) => {
	const t = trackOf(fileId);
	const f = stickFiles(t);
	const cues = change(readCues(f.ext));
	writeStick(t, { dat: withCues(f.dat, 'DAT', cues, 120), ext: withCues(f.ext, 'EXT', cues, 120) });
};
const stripWrote = (r: Rec): Rec => ({ ...r, tracks: r.tracks.map(({ wrote: _, ...t }) => t) });

// Give the second track three cues, so a reorder is a reorder.
saveBoothCues(db, fileTwo, [
	{ ms: 2000, num: -1, name: '', rgb: null },
	{ ms: 3000, num: 1, name: 'b', rgb: [255, 0, 0] },
	{ ms: 5000, num: 5, name: 'f', rgb: null },
], 'imported', 'k2');
assert((await syncStick(db, stick, sel, quiet)).ok, 'set up three cues on the second track');

// nothing changed
const rb0 = readBack(db, stick, readRecord(stick)!);
assert(!rb0.takeover && rb0.unreadable.length === 0 && rb0.tracks.length === 2 && rb0.tracks.every((t) => t.case === 'same'), `nothing changed → same (${JSON.stringify(cases(rb0))})`);

// the same cues re-saved as yours (an undo, a restore): Booth's output didn't change, so neither did Booth's side
const twoCues = [
	{ ms: 2000, num: -1, name: '', rgb: null },
	{ ms: 3000, num: 1, name: 'b', rgb: [255, 0, 0] as [number, number, number] },
	{ ms: 5000, num: 5, name: 'f', rgb: null },
];
saveBoothCues(db, fileTwo, twoCues);
assert(caseOf(readBack(db, stick, readRecord(stick)!), 'f-two') === 'same', 'the same cues re-saved as yours → same, not booth');
saveBoothCues(db, fileTwo, twoCues, 'imported', 'k2');

// player only / reorder only
rewriteCues('f-one', (c) => [...c, { start: 3, num: 1, name: '' }]);
rewriteCues('f-two', (c) => [...c].reverse());
const rb1 = readBack(db, stick, readRecord(stick)!);
assert(caseOf(rb1, 'f-one') === 'player', 'a cue added on the player → player');
assert(caseOf(rb1, 'f-two') === 'same', 'a reorder on the player → same');

// you only / both
saveBoothCues(db, fileTwo, [{ ms: 4000, num: 0, name: '', rgb: null }]);
saveBoothCues(db, fileOne, [{ ms: 1500, num: 2, name: '', rgb: null }]);
const rb2 = readBack(db, stick, readRecord(stick)!);
assert(caseOf(rb2, 'f-two') === 'booth', 'your new cue set alone → booth');
assert(caseOf(rb2, 'f-one') === 'both', 'player and you → both');

// Booth's version for the choose screen (step 3)
{
	const { wroteNow: wn } = await import('../src/lib/server/stick/wrote');
	const { analysisKeyFor: akf } = await import('../src/lib/server/stick/trackFiles');
	const oneBoth = rb2.tracks.find((t) => t.fileId === 'f-one')!;
	const t = trackOf('f-one');
	const key = akf(db, 'f-one', trackId.one, join(lib, 'one.mp3'), 8000, new Map());
	const now = wn(db, stick, { fileId: 'f-one', usbPath: t.usbPath, analysisKey: key, desired: { trackId: trackId.one, path: join(lib, 'one.mp3'), durationMs: 8000 } }, new Map());
	assert(!!oneBoth.boothNow && !!now && sameAnalysis(oneBoth.boothNow, now), "both: Booth's version now is kept for the choose screen");
	assert(rb0.tracks.every((x) => x.boothNow === null), 'same: no Booth version kept');
}

// nudge only (after a sync puts both sides level again)
// A track changed on both sides is now held by the sync (BOO-212): undo the player's cue so Booth's version goes out.
rewriteCues('f-one', (c) => c.filter((x) => !(x.num === 1 && x.start === 3)));
assert(caseOf(readBack(db, stick, readRecord(stick)!), 'f-one') === 'booth', "with the player's cue undone, only Booth changed");
assert((await syncStick(db, stick, sel, quiet)).ok, 'sync levels both tracks');
assert(readBack(db, stick, readRecord(stick)!).tracks.every((t) => t.case === 'same'), 'after the sync both read same');
const twoT = trackOf('f-two');
const twoFiles = stickFiles(twoT);
const twoDat = new Uint8Array(twoFiles.dat);
const twoPqtz = readSections(twoDat).sections.find((x) => x.tag === 'PQTZ')!;
new DataView(twoDat.buffer).setUint32(twoPqtz.bytes.byteOffset - twoDat.byteOffset + 16, 0x0008ff58);
writeStick(twoT, { dat: twoDat, ext: twoFiles.ext });
const rb3 = readBack(db, stick, readRecord(stick)!);
const two3rb = rb3.tracks.find((t) => t.fileId === 'f-two');
assert(two3rb?.case === 'player' && two3rb.stick.grid?.offsetMs === -168, 'a nudge on the player → player, −168 ms');
assert(caseOf(rb3, 'f-one') === 'same', 'the other track stays same');

// --- BOO-297: loose ends before the read-back acts.
const { wroteNow } = await import('../src/lib/server/stick/wrote');
const targetOf = (fileId: string, k: string) => {
	const t = trackOf(fileId);
	return { fileId, usbPath: t.usbPath, analysisKey: t.analysisKey, desired: { trackId: trackId[k], path: join(lib, `${k}.mp3`), durationMs: 8000 } };
};
// fingerprint without the audio
const oneMp3 = join(stick, trackOf('f-one').usbPath);
const oneNow = wroteNow(db, stick, targetOf('f-one', 'one'), new Map());
assert(!!oneNow && sameAnalysis(oneNow, trackOf('f-one').wrote!), "fingerprint without the audio: same as what went out");
renameSync(oneMp3, `${oneMp3}.away`);
let noAudio: ReturnType<typeof wroteNow> = null;
threw = false;
try {
	noAudio = wroteNow(db, stick, targetOf('f-one', 'one'), new Map());
} catch {
	threw = true;
}
renameSync(`${oneMp3}.away`, oneMp3);
assert(!threw && !!noAudio && sameAnalysis(noAudio, trackOf('f-one').wrote!), "fingerprinting doesn't read the stick's MP3");

// disagreeing lists from Booth aren't news
const oneT0 = trackOf('f-one');
const oneSaved = stickFiles(oneT0);
writeStick(oneT0, { dat: withCues(oneSaved.dat, 'DAT', [...readCues(oneSaved.ext), { start: 6, num: 1, name: '' }], 120), ext: oneSaved.ext });
const ldOf = (rb: ReturnType<typeof readBack>) => rb.tracks.find((t) => t.fileId === 'f-one')?.listsChanged;
assert(ldOf(readBack(db, stick, readRecord(stick)!)) === true, "the stick's lists disagree and Booth's didn't → listsChanged");
const recLD = readRecord(stick)!;
recLD.tracks.find((t) => t.fileId === 'f-one')!.wrote!.listsDisagree = true;
assert(ldOf(readBack(db, stick, recLD)) === false, 'Booth wrote disagreeing lists → not listsChanged');
// the dry run says listsChanged (on a file copy of the library)
const dbFile = join(dir, 'lib.db');
const dryRun = () => {
	rmSync(dbFile, { force: true });
	writeFileSync(dbFile, db.serialize());
	const p = Bun.spawnSync(['bun', 'scripts/stick-readback.ts', '--root', stick, '--db', dbFile], { env: { ...process.env, BOOTH_ANALYSIS_PATH: join(dir, 'analysis') } });
	return p.stdout.toString() + p.stderr.toString();
};
const dry1 = dryRun();
assert(/listsChanged/.test(dry1) && !/listsDisagree/.test(dry1), `the dry run prints listsChanged (${dry1.split('\n').filter((l) => /lists/.test(l)).join(' | ')})`);
writeStick(oneT0, oneSaved);

// unreadable, missing, not in the library
const oneDat = join(stick, oneT0.anlz.folder, `${oneT0.anlz.stem}.DAT`);
writeFileSync(oneDat, oneSaved.dat.subarray(0, Math.floor(oneSaved.dat.length / 2)));
assert(readBack(db, stick, readRecord(stick)!).unreadable.some((u) => u.fileId === 'f-one' && u.reason === 'unreadable'), '.DAT cut short → unreadable');
rmSync(oneDat);
assert(readBack(db, stick, readRecord(stick)!).unreadable.some((u) => u.fileId === 'f-one' && u.reason === 'missing'), 'no .DAT → missing');
writeStick(oneT0, oneSaved);
const recG = readRecord(stick)!;
const withGone = { ...recG, tracks: [...recG.tracks, { ...recG.tracks.find((t) => t.fileId === 'f-two')!, fileId: 'f-gone' }] };
assert(readBack(db, stick, withGone).unreadable.some((u) => u.fileId === 'f-gone' && u.reason === 'not-in-library'), 'a record track with no file row → not-in-library');
// trackOf wins when it answers; the read-back's own lookup covers the rest
const rbT = readBack(db, stick, withGone, { trackOf: (id) => (id === 'f-gone' ? { trackId: trackId.two, path: join(lib, 'two.mp3'), durationMs: 8000 } : undefined) });
assert(rbT.tracks.some((t) => t.fileId === 'f-gone') && !rbT.unreadable.some((u) => u.fileId === 'f-gone'), 'trackOf answers for a file the library lookup misses');
assert(caseOf(rbT, 'f-one') === 'same' && caseOf(rbT, 'f-two') === 'player', 'tracks trackOf leaves out are still looked up');

// --- The guard for what a player can't show (Review Focus 5). Booth's version: pad A named and coloured, pad E, a memory cue.
const boothSet: Cue[] = [
	{ start: 1, num: 0, name: 'a', rgb: [230, 40, 40] },
	{ start: 5, num: 4, name: 'drop', rgb: [48, 90, 255] },
	{ start: 6, num: -1, name: '' },
];
const withSet = (cues: Cue[]) => ({ dat: withCues(oneSaved.dat, 'DAT', cues, 120), ext: withCues(oneSaved.ext, 'EXT', cues, 120) });
const recFull = readRecord(stick)!;
const oneRec = recFull.tracks.find((t) => t.fileId === 'f-one')!;
oneRec.wrote = { ...readStickAnalysis(withSet(boothSet)), mine: oneRec.wrote!.mine };
delete (oneRec.wrote as { listsDisagree?: boolean }).listsDisagree;
const oneAfter = (cues: Cue[]) => {
	writeStick(oneT0, withSet(cues));
	return readBack(db, stick, recFull).tracks.find((t) => t.fileId === 'f-one')!;
};
const padEOf = (t: { stick: { cues: { num: number; ms: number; name: string }[] } }) => t.stick.cues.find((c) => c.num === 4);
const dropE = oneAfter(boothSet.filter((c) => c.num !== 4));
assert(dropE.case === 'same' && dropE.guarded && padEOf(dropE)?.name === 'drop' && padEOf(dropE)?.ms === 5000, `guard: dropped pad E is put back, and the track reads same (${dropE.case})`);
assert(oneAfter(boothSet).guarded === false, "guard: doesn't fire when nothing was dropped");
const noColour = oneAfter([{ start: 1, num: 0, name: '' }, ...boothSet.slice(1)]);
const padA = noColour.stick.cues.find((c) => c.num === 0);
assert(noColour.case === 'same' && noColour.guarded && padA?.name === 'a' && padA.colour === 0x2a, `guard: colour and name put back (${JSON.stringify(padA)})`);
const moved = oneAfter([{ ...boothSet[0], start: 2 }, boothSet[2]]);
assert(moved.case === 'player' && moved.stick.cues.find((c) => c.num === 0)?.ms === 2000 && padEOf(moved)?.ms === 5000, "guard doesn't undo a real change: moved pad A stays, pad E comes from Booth");
const newE = oneAfter([...boothSet.filter((c) => c.num !== 4), { start: 7, num: 4, name: '' }]);
assert(newE.case === 'player' && padEOf(newE)?.ms === 7000 && newE.stick.cues.filter((c) => c.num === 4).length === 1, "guard doesn't fill an occupied pad");
writeStick(oneT0, oneSaved);

// --- Settled after a stopped sync (Review Focus 1, read-back half): the library already holds the player's version.
const oneLib = boothCueRowsFor(db, [fileOne]).get('f-one')!.cues;
const extraCue: Cue = { start: 3, num: 1, name: '' };
rewriteCues('f-one', (c) => [...c, extraCue]);
assert(caseOf(readBack(db, stick, readRecord(stick)!), 'f-one') === 'player', 'set up: a cue added on the player');
saveBoothCues(db, fileOne, [...oneLib, { ms: 3000, num: 1, name: '', rgb: null }], 'player');
const settled = readBack(db, stick, readRecord(stick)!).tracks.find((t) => t.fileId === 'f-one')!;
assert(settled.case === 'booth' && settled.hold === null, `the player's version saved as yours → booth, not held (${settled.case}, ${settled.hold})`);

// --- What to hold.
saveBoothCues(db, fileOne, [{ ms: 7000, num: 2, name: '', rgb: null }]);
const both = readBack(db, stick, readRecord(stick)!);
assert(both.tracks.find((t) => t.fileId === 'f-one')?.hold === 'both', 'both → held');
assert(both.tracks.find((t) => t.fileId === 'f-two')?.case === 'player' && both.tracks.find((t) => t.fileId === 'f-two')?.hold === null, 'player with a constant grid → not held');
saveBoothCues(db, fileOne, oneLib);
writeStick(oneT0, oneSaved);
writeStick(oneT0, { dat: withCues(oneSaved.dat, 'DAT', [...readCues(oneSaved.ext), { start: 6, num: 1, name: '' }], 120), ext: oneSaved.ext });
const lc = readBack(db, stick, readRecord(stick)!).tracks.find((t) => t.fileId === 'f-one')!;
assert(lc.case === 'same' && lc.hold === 'lists-changed', `newly disagreeing lists → held whatever the case (${lc.case}, ${lc.hold})`);
writeStick(oneT0, oneSaved);
const twoSaved = stickFiles(twoT);
const twoVar = buildAnalysisFiles({ usbPath: twoT.usbPath, beats: varBeats, waveforms: ew, vbr });
const twoVarDat = withCues(twoVar.dat, 'DAT', readCues(twoSaved.ext), 120);
const twoVarPqtz = readSections(twoVarDat).sections.find((x) => x.tag === 'PQTZ')!;
new DataView(twoVarDat.buffer).setUint32(twoVarPqtz.bytes.byteOffset - twoVarDat.byteOffset + 16, 0x0008ff58);
writeStick(twoT, { dat: twoVarDat, ext: twoSaved.ext });
const vn = readBack(db, stick, readRecord(stick)!).tracks.find((t) => t.fileId === 'f-two')!;
assert(vn.case === 'player' && vn.stick.grid?.variable && vn.hold === 'variable-nudge', `a nudge on a variable-tempo grid → held (${vn.case}, ${vn.hold})`);
writeStick(twoT, twoSaved);

// --- Sections a player saved that Booth can't read (step 4): held, whatever the case.
assert(JSON.stringify(trackOf('f-one').wrote?.sections) === JSON.stringify(BUILT_SECTIONS), 'the record keeps the sections Booth wrote');
const oneFiles = stickFiles(oneT0);
writeStick(oneT0, { dat: oneFiles.dat, ext: withSection(oneFiles.ext, 'PSSI') });
const us = readBack(db, stick, readRecord(stick)!).tracks.find((t) => t.fileId === 'f-one')!;
assert(us.case === 'same' && us.hold === 'unknown-sections' && JSON.stringify(us.unknownSections) === JSON.stringify(['.EXT PSSI']), `an unknown section → held (${us.case}, ${us.hold}, ${us.unknownSections})`);
saveBoothCues(db, fileOne, [{ ms: 7000, num: 2, name: '', rgb: null }]);
rewriteCues('f-one', (c) => [...c, { start: 6, num: 1, name: '' }]);
writeStick(oneT0, { dat: stickFiles(oneT0).dat, ext: withSection(stickFiles(oneT0).ext, 'PSSI') });
const usBoth = readBack(db, stick, readRecord(stick)!).tracks.find((t) => t.fileId === 'f-one')!;
assert(usBoth.case === 'both' && usBoth.hold === 'unknown-sections', `changed on both sides with an unknown section → held, not the choose screen (${usBoth.case}, ${usBoth.hold})`);
saveBoothCues(db, fileOne, oneLib);
writeStick(oneT0, oneFiles);
// older records: Booth's builder set stands in for what it wrote
const noSections = (r: Rec): Rec => ({ ...r, tracks: r.tracks.map((t) => (t.wrote ? { ...t, wrote: { ...t.wrote, sections: undefined } } : t)) });
assert(readBack(db, stick, noSections(readRecord(stick)!)).tracks.every((t) => t.hold === null), 'an older record without sections, nothing added → nothing held');
writeStick(oneT0, { dat: withSection(oneFiles.dat, 'PQT2'), ext: oneFiles.ext });
const usOld = readBack(db, stick, noSections(readRecord(stick)!)).tracks.find((t) => t.fileId === 'f-one')!;
assert(usOld.hold === 'unknown-sections' && JSON.stringify(usOld.unknownSections) === JSON.stringify(['.DAT PQT2']), `an older record, a section added → held (${usOld.unknownSections})`);
const usStripped = readBack(db, stick, stripWrote(readRecord(stick)!)).tracks.find((t) => t.fileId === 'f-one')!;
assert(usStripped.hold === 'unknown-sections', `a record from before the fingerprint, a section added → held (${usStripped.case}, ${usStripped.hold})`);
writeStick(oneT0, oneFiles);
// a .2EX beside the files: Booth never writes one
const twoExPath = join(stick, oneT0.anlz.folder, `${oneT0.anlz.stem}.2EX`);
writeFileSync(twoExPath, withSection(oneFiles.ext, 'PWV7'));
const ux = readBack(db, stick, readRecord(stick)!).tracks.find((t) => t.fileId === 'f-one')!;
assert(ux.hold === 'unknown-sections' && JSON.stringify(ux.unknownSections) === JSON.stringify(['.2EX']), `a .2EX → held (${ux.unknownSections})`);
rmSync(twoExPath);
assert(readBack(db, stick, readRecord(stick)!).tracks.every((t) => t.hold === null), 'put back: nothing held');

// older record, key unchanged
const rb4 = readBack(db, stick, stripWrote(readRecord(stick)!));
assert(JSON.stringify(cases(rb4)) === JSON.stringify(cases(rb3)), `an older record classifies the same when keys match (${JSON.stringify(cases(rb4))})`);

// older record, key moved
saveGridEdit(db, fileOne, { tempoCenti: 12000, firstBeatMs: 40, firstBeatInBar: 1 }, 'edited', 'booth');
const rb5 = readBack(db, stick, stripWrote(readRecord(stick)!));
assert(caseOf(rb5, 'f-one') === 'unknown', "older record, key moved, stick isn't what Booth writes now → unknown");
assert(rb5.tracks.find((t) => t.fileId === 'f-one')?.hold === 'unknown', 'unknown → held');
assert(!!rb5.tracks.find((t) => t.fileId === 'f-one')?.boothNow, "unknown with Booth's files buildable: Booth's version kept");
const { analysisKeyFor } = await import('../src/lib/server/stick/trackFiles');
const oneT = trackOf('f-one');
const nowKey = analysisKeyFor(db, 'f-one', trackId.one, join(lib, 'one.mp3'), 8000, new Map());
assert(nowKey !== oneT.analysisKey, 'the grid edit moved the key');
writeStick(oneT, analysisFiles(db, { fileId: 'f-one', usbPath: oneT.usbPath, analysisKey: nowKey, desired: { trackId: trackId.one, path: join(lib, 'one.mp3'), durationMs: 8000 } }, join(stick, oneT.usbPath), new Map())!);
assert(caseOf(readBack(db, stick, stripWrote(readRecord(stick)!)), 'f-one') === 'booth', "older record, key moved, stick holds Booth's new files → booth");

// dropped from the selection: the record is read, not the selection
deletePlaylist(db, pl.id);
const rb6 = readBack(db, stick, readRecord(stick)!);
assert(rb6.tracks.length === 2 && caseOf(rb6, 'f-two') === 'player', 'tracks no longer selected are still read back');

// analysis 'none'
const rec7 = readRecord(stick)!;
const rb7 = readBack(db, stick, { ...rec7, tracks: rec7.tracks.map((t) => (t.fileId === 'f-one' ? { ...t, analysisKey: 'none' } : t)) });
assert(!rb7.tracks.some((t) => t.fileId === 'f-one') && !rb7.unreadable.some((u) => u.fileId === 'f-one'), "a track sent without analysis isn't read");

// unreadable
rmSync(join(stick, oneT.anlz.folder, `${oneT.anlz.stem}.EXT`));
const rb8 = readBack(db, stick, readRecord(stick)!);
assert(rb8.unreadable.some((u) => u.fileId === 'f-one' && u.reason === 'no-ext') && !rb8.tracks.some((t) => t.fileId === 'f-one'), 'a missing .EXT is unreadable, not a case');
assert(caseOf(rb8, 'f-two') === 'player', "and the other track's result doesn't change");

// older record, the stick audio is gone: the fingerprint doesn't need it
rmSync(join(stick, twoT.usbPath));
const rb8a = readBack(db, stick, stripWrote(readRecord(stick)!));
assert(caseOf(rb8a, 'f-two') === 'player', 'an older record is worked out without the stick audio');
// older record, Booth can't build the track's files now (its analysis is gone): can't tell, and nothing else changes
const twoWave = waveformPath('f-two');
renameSync(twoWave, `${twoWave}.away`);
const rb8b = readBack(db, stick, stripWrote(readRecord(stick)!));
const two8b = rb8b.tracks.find((t) => t.fileId === 'f-two');
assert(two8b?.case === 'unknown' && two8b.wrote === null, "a track Booth can't rebuild reads as unknown with nothing to compare, not a crash");
assert(two8b?.boothNow === null, "can't build: no Booth version for the choose screen");
assert(rb8b.unreadable.some((u) => u.fileId === 'f-one' && u.reason === 'no-ext'), 'the other track is still reported');
const recBefore8 = readRecord(stick)!;
writeRecord(stick, stripWrote(recBefore8));
const dry8 = dryRun();
const dryTwo = dry8.split('\n').find((l) => l.includes(twoT.usbPath)) ?? '';
assert(/unknown/.test(dryTwo) && !/→/.test(dryTwo), `the dry run prints unknown, not a cue count (${dryTwo.trim()})`);
writeRecord(stick, recBefore8);
renameSync(`${twoWave}.away`, twoWave);

// takeover
const pdbPath = join(stick, 'PIONEER/rekordbox/export.pdb');
writeFileSync(pdbPath, buildDatabase(Object.values(Table).map((type) => ({ type, rows: [] }))));
const rb9 = readBack(db, stick, readRecord(stick)!);
assert(rb9.takeover && rb9.tracks.length === 0 && rb9.unreadable.length === 0, 'a database rewritten elsewhere → takeover, no read-back');

rmSync(dir, { recursive: true, force: true });
if (failures) process.exit(1);
