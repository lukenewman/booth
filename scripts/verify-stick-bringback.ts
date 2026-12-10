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

rmSync(dir, { recursive: true, force: true });
if (failures) process.exit(1);
