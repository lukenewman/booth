// What the deck shows for a track: its file, grid and cues on the browser's time base.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { saveImportChoices, type ImportChoices } from '../src/lib/server/grid/rekordboxChoice';
import { beatsFromStored } from '../src/lib/server/analysis/grid';
import { deckTrack, gridCandidates } from '../src/lib/server/deck/deckData';
import { clearGridEdit, saveGridEdit } from '../src/lib/server/grid/edits';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;
// Whose grid leads comes from the last import's choices: none saved means Booth's; grids on means rekordbox's wherever it has one.
const GRIDS: ImportChoices = { grids: true, cues: true, cuesGrid: true };
const useChoices = (c: ImportChoices | null) => (c ? saveImportChoices(db, c) : db.exec('DELETE FROM rekordbox_choice'));

const dir = mkdtempSync(join(tmpdir(), 'booth-deck-'));
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: ['one', 'two', 'three'].map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: join(dir, `${k}.mp3`), releaseExternalId: 'alb' })),
});
for (const k of ['one', 'two', 'three']) {
	writeFileSync(join(dir, `${k}.mp3`), k);
	db.prepare(`INSERT INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, join(dir, `${k}.mp3`));
}
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));

const grid = { periodMs: 500, offsetMs: 120, barPhase: 1, shiftMs: 45 };
db.prepare(
	`INSERT INTO file_analysis (file_id, version, status, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform)
	 VALUES ('f-one', 1, 'ok', 200000, 120, ?, ?, ?, ?, 1)`,
).run(grid.periodMs, grid.offsetMs, grid.barPhase, grid.shiftMs);
db.prepare(`INSERT INTO file_analysis (file_id, version, status, duration_ms, has_waveform) VALUES ('f-two', 1, 'no_pulse', 90000, 1)`).run();

// Booth's grid, on the browser's time base: the stick's first beat minus the shift.
useChoices(null);
const one = deckTrack(db, id.one)!;
const stick = beatsFromStored(grid, 200000);
assert(one.status === 'ok' && one.fileId === 'f-one', 'analysed file: ok');
assert(one.prep !== null, 'a track with a file has readiness');
assert(one.grid?.source === 'booth' && near(one.grid.periodMs, 6_000_000 / stick[0].tempoCenti, 0.001), 'period is the stick tempo');
const firstMs = stick[0].timeMs - grid.shiftMs;
const expectFirst = firstMs < 0 ? firstMs + one.grid!.periodMs : firstMs;
assert(near(one.grid!.firstBeatMs, expectFirst), `first beat on the browser time base (${one.grid!.firstBeatMs} vs ${expectFirst})`);
assert(one.grid!.bpm === stick[0].tempoCenti / 100, 'bpm to two decimals');
assert(one.waveformUrl?.startsWith('/api/deck/waveform/f-one?v=') ?? false, 'waveform url carries a version');

// Bar placement: every beat k from firstBeatMs has place ((firstBeatInBar - 1 + k) % 4) + 1, same as the stick's beatInBar.
const g = one.grid!;
const placeAt = (ms: number) => ((g.firstBeatInBar - 1 + Math.round((ms - g.firstBeatMs) / g.periodMs)) % 4 + 4) % 4 + 1;
const sample = stick.slice(10, 14);
assert(sample.every((b) => placeAt(b.timeMs - grid.shiftMs) === b.beatInBar), 'bar lines match the stick grid');

// No pulse: waveform, no grid.
const two = deckTrack(db, id.two)!;
assert(two.status === 'no_pulse' && two.grid === null && two.waveformUrl !== null, 'no pulse: waveform only');

// Not analysed yet.
const three = deckTrack(db, id.three)!;
assert(three.status === 'pending' && three.waveformUrl === null, 'not analysed: pending');

// A missing file.
db.prepare(`UPDATE audio_file SET present = 0 WHERE id = 'f-three'`).run();
assert(deckTrack(db, id.three)!.status === 'missing', 'missing file: missing');

// rekordbox's cues and grid, converted from rekordbox time.
const cues = [{ start: 10, num: 0, name: 'Drop', rgb: [230, 40, 40] }, { start: 60.5, num: -1, name: '' }];
const rbGrid = [{ start: 0.02, bpm: 124, meter: '4/4', beat: 3 }]; // 20 ms in rekordbox time is before zero in browser time
const facet = db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', ?, ?)`);
facet.run(id.one, 'cues', JSON.stringify(cues));
facet.run(id.one, 'grid', JSON.stringify(rbGrid));
const cued = deckTrack(db, id.one)!;
assert(cued.cueSource === 'rekordbox' && cued.cues.length === 2, 'rekordbox cues shown');
assert(near(cued.cues[0].ms, 10_000 - grid.shiftMs) && cued.cues[0].name === 'Drop' && cued.cues[0].rgb?.[0] === 230, 'cue on the browser time base');
assert(cued.cues[1].num === -1 && cued.cues[1].rgb === null, 'memory cue without colour');
const tenth = (x: number) => Math.abs(x * 10 - Math.round(x * 10)) < 1e-6;
db.prepare(`UPDATE file_analysis SET grid_shift_ms = 44.657 WHERE file_id = 'f-one'`).run();
const oddShift = deckTrack(db, id.one)!;
db.prepare(`UPDATE file_analysis SET grid_shift_ms = ? WHERE file_id = 'f-one'`).run(grid.shiftMs);
assert(oddShift.cues.every((c) => tenth(c.ms)) && cued.cues.every((c) => tenth(c.ms)), `rekordbox's times shown on the 0.1 ms Booth stores, so a saved set matches the screen (${oddShift.cues.map((c) => c.ms)})`);
assert(cued.grid?.source === 'booth', "no choices saved: Booth's grid even with rekordbox's present");
useChoices({ grids: false, cues: true, cuesGrid: true });
assert(deckTrack(db, id.one)!.base?.source === 'rekordbox', "cues + sub-option on a track rekordbox gave cues: rekordbox's grid");
useChoices({ grids: false, cues: true, cuesGrid: false });
assert(deckTrack(db, id.one)!.base?.source === 'booth', "cues without the sub-option: Booth's grid");
useChoices(null);

useChoices(GRIDS);
const rb = deckTrack(db, id.one)!;
assert(rb.grid?.source === 'rekordbox' && near(rb.grid.periodMs, 60000 / 124, 0.001) && rb.grid.bpm === 124, "setting on rekordbox: rekordbox's grid");
assert(near(rb.grid!.firstBeatMs, 20 - grid.shiftMs + 60000 / 124) && rb.grid!.firstBeatInBar === 4, 'rekordbox first beat moved past zero, bar place advanced');
useChoices(null);

// A chosen file: the deck follows it, not the track's default.
db.prepare(`INSERT INTO audio_file (id, path) VALUES ('f-alt', ?)`).run(join(dir, 'alt.mp3'));
writeFileSync(join(dir, 'alt.mp3'), 'alt');
assert(deckTrack(db, id.one, 'f-alt')!.fileId === 'f-alt', 'chosen file wins');
assert(deckTrack(db, 'nope') === null, 'unknown track: null');

// An unplugged drive before the next sync: present is still 1 but the file is gone.
const { rmSync } = await import('node:fs');
db.prepare(`UPDATE audio_file SET present = 1 WHERE id = 'f-three'`).run();
rmSync(join(dir, 'three.mp3'));
assert(deckTrack(db, id.three)!.status === 'missing', 'file gone from disk: missing, not analysing');
db.prepare(`UPDATE audio_file SET present = 1 WHERE id = 'f-two'`).run();

// The link names one file, playback's path another (a managed copy after a takeover): the deck shows what plays.
db.prepare(`UPDATE match_key SET key_value = ? WHERE entity_kind = 'track' AND entity_id = ? AND key_type = 'file_path'`).run(join(dir, 'alt.mp3'), id.two);
assert(deckTrack(db, id.two)!.fileId === 'f-alt', 'default file is the one playback streams');
db.prepare(`UPDATE match_key SET key_value = ? WHERE entity_kind = 'track' AND entity_id = ? AND key_type = 'file_path'`).run(join(dir, 'two.mp3'), id.two);
assert(deckTrack(db, id.two)!.fileId === 'f-two', 'and follows it back');
// Your edit wins over Booth's grid, and "↺" goes back to Booth's.
useChoices(null);
const spec = { tempoCenti: 12400, firstBeatMs: 77.5, firstBeatInBar: 3 };
saveGridEdit(db, { id: 'f-one', fingerprint: null }, spec, 'edited', 'booth');
let e1 = deckTrack(db, id.one)!;
assert(e1.edit === 'edited' && e1.grid?.source === 'edit' && e1.grid.firstBeatMs === 77.5 && e1.grid.firstBeatInBar === 3 && e1.grid.bpm === 124, 'edit wins, untouched by any shift');
assert(e1.base?.source === 'booth' && e1.base.firstBeatMs === one.grid!.firstBeatMs, "base is Booth's grid");
assert(e1.editable, 'an analysed, present file is editable');

// Re-analysis (a new grid and a new shift) moves the base, never the edit.
db.prepare(`UPDATE file_analysis SET grid_offset_ms = 300, grid_shift_ms = 65, analysed_at = 'later' WHERE file_id = 'f-one'`).run();
e1 = deckTrack(db, id.one)!;
assert(e1.grid?.firstBeatMs === 77.5 && e1.grid.tempoCenti === 12400, 're-analysis leaves the edit where it was');
assert(e1.base!.firstBeatMs !== one.grid!.firstBeatMs, 'and moves the base');

// With the setting on rekordbox the edit still wins; base is rekordbox's grid.
db.prepare(`INSERT OR REPLACE INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'grid', ?)`).run(id.one, JSON.stringify([{ start: 0.2, bpm: 120, beat: 1 }]));
useChoices(GRIDS);
e1 = deckTrack(db, id.one)!;
assert(e1.grid?.source === 'edit' && e1.base?.source === 'rekordbox', 'grids on: edit wins, base is rekordbox');
saveGridEdit(db, { id: 'f-one', fingerprint: null }, spec, 'confirmed', 'rekordbox');
e1 = deckTrack(db, id.one)!;
assert(e1.grid?.source === 'edit' && e1.edit === 'confirmed' && e1.base?.source === 'rekordbox', "grids on, confirmed edit: the edit shows, base is rekordbox's for ↺");
clearGridEdit(db, { id: 'f-one', fingerprint: null });
assert(deckTrack(db, id.one)!.grid?.source === 'rekordbox' && deckTrack(db, id.one)!.edit === null, 'cleared: back to the base');
useChoices(null);

// No steady beat: no base, but a typed grid is an edit like any other.
saveGridEdit(db, { id: 'f-two', fingerprint: null }, { tempoCenti: 9000, firstBeatMs: 10, firstBeatInBar: 1 }, 'edited', 'none');
const t2 = deckTrack(db, id.two)!;
assert(t2.base === null && t2.grid?.source === 'edit' && t2.editable, 'no_pulse: a typed grid shows, still editable');

// Not editable: not analysed yet, or the file is missing.
assert(!deckTrack(db, id.three)!.editable, 'pending: not editable');
// Grid unsure: Booth's grid with low confidence; not when it's your edit or rekordbox's.
db.prepare(`UPDATE file_analysis SET grid_confidence = 0.2 WHERE file_id = 'f-one'`).run();
useChoices(null);
assert(deckTrack(db, id.one)!.gridUnsure && deckTrack(db, id.one)!.confidence === 0.2, "low confidence: Booth's grid is unsure");
saveGridEdit(db, { id: 'f-one', fingerprint: null }, { tempoCenti: 12000, firstBeatMs: 10, firstBeatInBar: 1 }, 'confirmed', 'booth');
assert(!deckTrack(db, id.one)!.gridUnsure, 'confirmed: not unsure');
clearGridEdit(db, { id: 'f-one', fingerprint: null });
db.prepare(`UPDATE file_analysis SET grid_confidence = NULL WHERE file_id = 'f-one'`).run();
assert(!deckTrack(db, id.one)!.gridUnsure, 'unknown confidence (analysed before version 2): not flagged');

// Both candidate grids, whatever the setting; the comparison uses every rekordbox section on clock 1.
db.prepare(`INSERT OR REPLACE INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'grid', ?)`).run(id.one, JSON.stringify([{ start: 0.2, bpm: 120, beat: 1 }]));
for (const src of ['booth', 'rekordbox'] as const) {
	useChoices(src === 'rekordbox' ? GRIDS : null);
	const c = deckTrack(db, id.one)!.candidates;
	assert(c !== null && c.booth?.source === 'booth' && c.rekordbox.source === 'rekordbox' && c.comparison !== null && typeof c.comparison.diff === 'string', `setting ${src}: both candidates and a comparison`);
	assert(c !== null && !c.variableTempo && c.rekordbox.bpm === 120, `setting ${src}: one section is not variable tempo`);
}
useChoices(null);
const withBoth = deckTrack(db, id.one)!.candidates;
saveGridEdit(db, { id: 'f-one', fingerprint: null }, { tempoCenti: 12400, firstBeatMs: 77.5, firstBeatInBar: 3 }, 'edited', 'booth');
const edited = deckTrack(db, id.one)!;
assert(edited.grid?.source === 'edit' && JSON.stringify(edited.candidates) === JSON.stringify(withBoth), 'a saved edit leaves the candidates as they were');
clearGridEdit(db, { id: 'f-one', fingerprint: null });
// Every section counts: first section on Booth's own beats agrees; a second tempo after 100 s drops it to 'drift'.
const boothG = deckTrack(db, id.one)!.candidates!.booth!;
const shiftNow = (db.prepare(`SELECT grid_shift_ms AS s FROM file_analysis WHERE file_id = 'f-one'`).get() as { s: number }).s;
const sec1 = { start: (boothG.firstBeatMs + shiftNow) / 1000, bpm: boothG.bpm, beat: boothG.firstBeatInBar };
const setSections = (secs: object[]) => db.prepare(`INSERT OR REPLACE INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'grid', ?)`).run(id.one, JSON.stringify(secs));
setSections([sec1]);
const single = deckTrack(db, id.one)!.candidates!;
assert(!single.variableTempo && single.comparison?.diff === 'agree' && single.comparison.aligned === 1, 'one section on the same beats: agree, all aligned');
setSections([sec1, { start: 100.2, bpm: 90, beat: 1 }]);
const variable = deckTrack(db, id.one)!.candidates!;
assert(variable.variableTempo && variable.comparison?.diff === 'drift' && variable.comparison.aligned < 0.95, `a second section changes the outcome: agree becomes drift (${variable.comparison?.diff}, ${variable.comparison?.aligned})`);
// Section order doesn't matter: unsorted gives the same candidates as sorted.
setSections([{ start: 100.2, bpm: 90, beat: 1 }, sec1]);
assert(JSON.stringify(deckTrack(db, id.one)!.candidates) === JSON.stringify(variable), 'unsorted sections give the same candidates as sorted');
assert(gridCandidates(null, [], 0, 1000) === null, 'no sections: null candidates, no throw');
// rekordbox's grid, no analysis row.
db.prepare(`INSERT OR REPLACE INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'grid', ?)`).run(id.three, JSON.stringify([{ start: 0, bpm: 120, beat: 1 }]));
db.prepare(`UPDATE audio_file SET present = 1 WHERE id = 'f-three'`).run();
const noAnalysis = deckTrack(db, id.three)!.candidates;
assert(noAnalysis !== null && noAnalysis.booth === null && noAnalysis.comparison === null && noAnalysis.rekordbox.bpm === 120, 'no analysis: rekordbox candidate only');
// No rekordbox grid.
assert(deckTrack(db, id.two)!.candidates === null, 'no rekordbox grid: no candidates');
if (failures) process.exit(1);
