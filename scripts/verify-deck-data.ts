// What the deck shows for a track: its file, grid and cues on the browser's time base.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { setBpmSource } from '../src/lib/server/library/bpm';
import { beatsFromStored } from '../src/lib/server/analysis/grid';
import { deckTrack } from '../src/lib/server/deck/deckData';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;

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
setBpmSource('booth');
const one = deckTrack(db, id.one)!;
const stick = beatsFromStored(grid, 200000);
assert(one.status === 'ok' && one.fileId === 'f-one', 'analysed file: ok');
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
assert(cued.grid?.source === 'booth', "setting on Booth: Booth's grid even with rekordbox's present");

setBpmSource('rekordbox');
const rb = deckTrack(db, id.one)!;
assert(rb.grid?.source === 'rekordbox' && near(rb.grid.periodMs, 60000 / 124, 0.001) && rb.grid.bpm === 124, "setting on rekordbox: rekordbox's grid");
assert(near(rb.grid!.firstBeatMs, 20 - grid.shiftMs + 60000 / 124) && rb.grid!.firstBeatInBar === 4, 'rekordbox first beat moved past zero, bar place advanced');
setBpmSource('booth');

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
if (failures) process.exit(1);
