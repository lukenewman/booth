// Readiness: grid trusted (or yours), at least one cue, or marked ready. Same answer on track rows and in the deck.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { rekordboxGridTracks, saveImportChoices } from '../src/lib/server/grid/rekordboxChoice';
import { prepOf, needsPrep, prepSummary } from '../src/lib/deck/prep';
import { prepForTracks } from '../src/lib/server/deck/prep';
import { validCues } from '../src/lib/deck/cueEdit';
import { deckTrack } from '../src/lib/server/deck/deckData';
import { getTracksByIds } from '../src/lib/server/library/queries';
import { saveBoothCues } from '../src/lib/server/grid/cues';
import { markReady } from '../src/lib/server/grid/ready';
import { saveGridEdit } from '../src/lib/server/grid/edits';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// The rule on its own.
const base = { analysing: false, gridSource: 'booth' as const, confidence: 0.9, cueCount: 1, marked: false };
assert(prepOf(base).ready, 'confident grid and a cue: ready');
assert(!prepOf({ ...base, cueCount: 0 }).ready && prepOf({ ...base, cueCount: 0 }).noCues, 'no cues: not ready');
assert(prepOf({ ...base, confidence: 0.2 }).gridUnsure, 'low confidence on Booth’s grid: unsure');
assert(!prepOf({ ...base, confidence: null }).gridUnsure, 'unknown confidence is never flagged');
assert(!prepOf({ ...base, gridSource: 'edit', confidence: 0.2 }).gridUnsure, 'your grid is never unsure');
assert(!prepOf({ ...base, gridSource: 'rekordbox', confidence: 0.2 }).gridUnsure, "rekordbox's grid is never unsure");
assert(prepOf({ ...base, gridSource: null }).noGrid, 'no grid shown: no grid');
const pending = prepOf({ ...base, gridSource: null, analysing: true });
assert(pending.analysing && !pending.noGrid && !pending.ready, 'analysing: not "no grid", not ready');
assert(prepOf({ ...base, gridSource: null, cueCount: 0, marked: true }).ready, 'marked ready overrides');
assert(needsPrep(prepOf({ ...base, cueCount: 0 })) && !needsPrep(null), 'needsPrep');
assert(prepSummary(prepOf({ ...base, confidence: 0.2, cueCount: 0 })) === 'Grid unsure · No cues', 'summary names what’s missing');

// Through the database.
const dir = mkdtempSync(join(tmpdir(), 'booth-prep-'));
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const names = ['sure', 'unsure', 'pending', 'nopulse', 'rbcues'];
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: join(dir, `${k}.mp3`), releaseExternalId: 'alb' })),
});
for (const k of names) {
	writeFileSync(join(dir, `${k}.mp3`), k);
	db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES (?, ?, ?)`).run(`f-${k}`, join(dir, `${k}.mp3`), `fp-${k}`);
}
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
const analysed = db.prepare(
	`INSERT INTO file_analysis (file_id, version, status, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform, grid_confidence)
	 VALUES (?, 2, 'ok', 200000, 120, 500, 120, 1, 0, 1, ?)`,
);
analysed.run('f-sure', 0.9);
analysed.run('f-unsure', 0.2);
analysed.run('f-rbcues', 0.9);
db.prepare(`INSERT INTO file_analysis (file_id, version, status, duration_ms, has_waveform) VALUES ('f-nopulse', 2, 'no_pulse', 90000, 1)`).run();
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'cues', ?)`)
	.run(id.rbcues, JSON.stringify([{ start: 1.5, num: 0, name: 'A' }]));

const p = prepForTracks(db, Object.values(id));
assert(p.get(id.sure)!.noCues && !p.get(id.sure)!.gridUnsure, 'sure grid, no cues');
assert(p.get(id.unsure)!.gridUnsure, 'unsure grid flagged');
assert(p.get(id.pending)!.analysing, 'not analysed yet: analysing');
assert(p.get(id.nopulse)!.noGrid, 'no steady beat: no grid');
assert(p.get(id.rbcues)!.ready, "rekordbox's cues count");

// Booth's set wins over rekordbox's, even empty: a rekordbox import can't undo your deletes.
saveBoothCues(db, { id: 'f-rbcues', fingerprint: 'fp-rbcues' }, []);
assert(prepForTracks(db, [id.rbcues]).get(id.rbcues)!.noCues, "an empty Booth set hides rekordbox's cues");
const d = deckTrack(db, id.rbcues)!;
assert(d.cueSource === 'booth' && d.cues.length === 0, 'the deck shows the empty Booth set');
db.prepare(`UPDATE source_facets SET value = ? WHERE entity_id = ? AND key = 'cues'`).run(JSON.stringify([{ start: 9, num: 1, name: 'new' }]), id.rbcues);
assert(deckTrack(db, id.rbcues)!.cues.length === 0, 'a rekordbox import after a Booth edit changes nothing in the deck');

// Booth's cues come out on the stored clock, unshifted.
saveBoothCues(db, { id: 'f-sure', fingerprint: 'fp-sure' }, [{ num: 2, ms: 5000, name: 'Drop', rgb: null }]);
const sure = deckTrack(db, id.sure)!;
assert(sure.cues[0].ms === 5000 && sure.prep!.ready, 'Booth cue shown as stored; track now ready');

// Your grid clears "unsure"; a mark makes anything ready.
saveGridEdit(db, { id: 'f-unsure', fingerprint: 'fp-unsure' }, { tempoCenti: 12000, firstBeatMs: 120, firstBeatInBar: 1 }, 'confirmed', 'booth');
assert(!prepForTracks(db, [id.unsure]).get(id.unsure)!.gridUnsure, 'confirming the grid clears unsure');
markReady(db, { id: 'f-nopulse', fingerprint: 'fp-nopulse' });
assert(prepForTracks(db, [id.nopulse]).get(id.nopulse)!.ready, 'marked ready');

// A coloured memory cue from rekordbox shows without colour, so the first edit's copy-over is a valid Booth set.
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'cues', ?)`)
	.run(id.nopulse, JSON.stringify([{ start: 4, num: -1, name: 'Out', rgb: [230, 40, 40] }]));
assert(deckTrack(db, id.nopulse)!.cues[0].rgb === null, 'memory cues show without colour');

// A rekordbox loop keeps its end through the deck (so the first edit's copy-over keeps it).
db.prepare(`UPDATE source_facets SET value = ? WHERE entity_id = ? AND key = 'cues'`)
	.run(JSON.stringify([{ start: 4, end: 8, num: 2, name: 'Loop' }, { start: 4, num: -1, name: '' }, { start: 10, end: 12, num: -1, name: '' }]), id.nopulse);
const looped = deckTrack(db, id.nopulse)!;
const hotLoop = looped.cues.find((c) => c.num === 2)!;
assert(hotLoop.end !== undefined && Math.abs(hotLoop.end - hotLoop.ms - 4000) < 1e-6, 'a hot loop keeps its end on the deck clock');
assert(looped.cues.filter((c) => c.num < 0).length === 2 && looped.cues.some((c) => c.num < 0 && c.end !== undefined), 'a memory loop keeps its end');

// rekordbox sets Booth wouldn't store as they are (a long name, a pad past H) are made storable on the way in.
db.prepare(`UPDATE source_facets SET value = ? WHERE entity_id = ? AND key = 'cues'`)
	.run(JSON.stringify([{ start: 4, num: 0, name: 'x'.repeat(80) }, { start: 6, num: 9, name: 'far pad' }]), id.nopulse);
const odd = deckTrack(db, id.nopulse)!;
assert(odd.cues.length === 1 && odd.cues[0].name.length === 64 && validCues(odd.cues), "rekordbox's long names are cut and pads past H dropped, so the set stays editable");

// gridSource is rekordbox's exactly where the choices cover the track and there's no edit.
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'grid', ?)`).run(id.sure, JSON.stringify([{ start: 0.1, bpm: 120, beat: 1 }]));
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'grid', ?)`).run(id.unsure, JSON.stringify([{ start: 0.1, bpm: 120, beat: 1 }]));
const srcOf = (t: string) => deckTrack(db, t)!.grid?.source;
assert(srcOf(id.sure) === 'booth', 'no choices: Booth grid in the deck');
assert(!prepForTracks(db, [id.sure]).get(id.sure)!.gridUnsure, 'no choices: prep reads Booth');
saveImportChoices(db, { grids: true, cues: true, cuesGrid: true });
const covered = rekordboxGridTracks(db, Object.values(id));
assert(covered.has(id.sure) && covered.has(id.unsure) && !covered.has(id.pending), 'grids on: tracks with a rekordbox grid are covered');
db.prepare(`UPDATE file_analysis SET grid_confidence = 0.2 WHERE file_id = 'f-sure'`).run();
assert(!prepForTracks(db, [id.sure]).get(id.sure)!.gridUnsure && srcOf(id.sure) === 'rekordbox', "covered, no edit: rekordbox's grid, so never unsure");
assert(!prepForTracks(db, [id.unsure]).get(id.unsure)!.gridUnsure, 'covered with a confirmed edit: still not unsure (edit)');
saveImportChoices(db, { grids: false, cues: true, cuesGrid: true });
assert(prepForTracks(db, [id.sure]).get(id.sure)!.gridUnsure, "cues + sub-option, track without rekordbox cues: Booth's unsure grid");
db.prepare(`UPDATE file_analysis SET grid_confidence = 0.9 WHERE file_id = 'f-sure'`).run();
db.exec('DELETE FROM rekordbox_choice');

// Rows and the deck agree.
const rows = getTracksByIds(db, Object.values(id));
for (const k of names) assert(JSON.stringify(rows.get(id[k])!.prep) === JSON.stringify(deckTrack(db, id[k])!.prep), `row and deck agree: ${k}`);

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
