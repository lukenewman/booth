// rekordbox import with two choices (BOO-146): storage, precedence, cues, comparisons, import on request.
// Made-up tracks only, in-memory databases.
import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { hasTable } from '../src/lib/server/db/hasTable';
import { DEFAULT_CHOICES, readImportChoices, rekordboxGridTracks, saveImportChoices, usesRekordboxGrid } from '../src/lib/server/grid/rekordboxChoice';
import { stripLocalOnly } from '../src/lib/server/cloud/snapshotStrip';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// ---- Task 1: storage ----
{
	// An existing cue set from before the migration reads as mine.
	const old = new Database(':memory:');
	const dir = 'src/lib/server/db/migrations/';
	old.exec(`CREATE TABLE _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
	for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '037').sort()) {
		old.exec(readFileSync(dir + f, 'utf8'));
		old.prepare('INSERT INTO _migrations (id) VALUES (?)').run(f);
	}
	old.exec(`INSERT INTO cue_set (file_id, fingerprint, cues) VALUES ('a', 'fpa', '[]')`);
	runMigrations(old);
	const r = old.prepare(`SELECT origin, import_key FROM cue_set WHERE file_id = 'a'`).get() as { origin: string; import_key: string | null };
	assert(r.origin === 'mine' && r.import_key === null, 'an existing cue set is mine after the migration');
	assert(!hasTable(old, 'grid_choice'), 'no grid_choice table');

	const db = new Database(':memory:');
	runMigrations(db);
	assert(hasTable(db, 'rekordbox_choice') && hasTable(db, 'grid_compare') && hasTable(db, 'grid_verdict'), 'new tables exist');
	assert(!hasTable(db, 'nope'), 'hasTable: a missing table');
	assert(readImportChoices(db) === null, 'fresh db: no choices');
	saveImportChoices(db, { grids: false, cues: true, cuesGrid: false });
	let c = readImportChoices(db);
	assert(c?.grids === false && c.cues === true && c.cuesGrid === false, 'choices round trip');
	saveImportChoices(db, { grids: true, cues: false, cuesGrid: true });
	c = readImportChoices(db);
	assert(c?.grids === true && c.cues === false && c.cuesGrid === true, 'saving again replaces');
	assert((db.prepare(`SELECT COUNT(*) n FROM rekordbox_choice`).get() as { n: number }).n === 1, 'one choices row');
	assert(DEFAULT_CHOICES.grids === false && DEFAULT_CHOICES.cues && DEFAULT_CHOICES.cuesGrid, 'defaults: grids off, cues on, sub-option on');

	// grid_compare has no adopted-grid columns; grid_verdict checks its value; cue_set origin is open.
	const cols = (db.prepare(`PRAGMA table_info(grid_compare)`).all() as { name: string }[]).map((x) => x.name);
	assert(!cols.includes('tempo_centi') && !cols.includes('first_beat_ms') && cols.includes('has_cues'), 'grid_compare without adopted-grid columns');
	let bad = false;
	try { db.exec(`INSERT INTO grid_verdict (track_id, file_id, diff, verdict) VALUES ('t', 'f', 'tempo', 'maybe')`); } catch { bad = true; }
	assert(bad, 'grid_verdict rejects an unknown verdict');
	db.exec(`INSERT INTO cue_set (file_id, cues, origin) VALUES ('x', '[]', 'player')`);
	assert(true, 'cue_set origin takes a new value without a CHECK');

	// The pure rule.
	const T = { grids: true, cues: false, cuesGrid: false };
	const C = { grids: false, cues: true, cuesGrid: true };
	assert(usesRekordboxGrid(null, true, true) === false, 'no choices: Booth');
	assert(usesRekordboxGrid(T, true, false) === true, 'grids on: rekordbox');
	assert(usesRekordboxGrid(C, true, true) === true, 'cues + sub-option, track with cues: rekordbox');
	assert(usesRekordboxGrid(C, true, false) === false, 'cues + sub-option, track without cues: Booth');
	assert(usesRekordboxGrid({ grids: false, cues: false, cuesGrid: true }, true, true) === false, 'sub-option only counts under cues');
	assert(usesRekordboxGrid({ grids: false, cues: true, cuesGrid: false }, true, true) === false, 'cues without sub-option: Booth');
	assert(usesRekordboxGrid({ ...T, cues: true }, false, true) === false, 'no rekordbox grid: Booth');

	// Per track from the facets.
	const facet = (t: string, key: string) => db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', ?, '[]')`).run(t, key);
	facet('both', 'grid'); facet('both', 'cues'); facet('gridonly', 'grid'); facet('cuesonly', 'cues');
	db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', 'other', 'booth', 'grid', '[]')`).run();
	saveImportChoices(db, C);
	let s = rekordboxGridTracks(db, ['both', 'gridonly', 'cuesonly', 'other']);
	assert(s.size === 1 && s.has('both'), `cues + sub-option: only the track with grid and cues (${[...s]})`);
	saveImportChoices(db, T);
	s = rekordboxGridTracks(db, ['both', 'gridonly', 'cuesonly', 'other']);
	assert(s.size === 2 && s.has('both') && s.has('gridonly'), 'grids on: every track with a rekordbox grid');
	const many = Array.from({ length: 1200 }, (_, i) => `m${i}`);
	for (const t of many) facet(t, 'grid');
	assert(rekordboxGridTracks(db, many).size === 1200, 'chunks past 500 ids');
	db.exec(`DELETE FROM rekordbox_choice`);
	assert(rekordboxGridTracks(db, ['both']).size === 0, 'no choices: no track');

	// The cloud snapshot loses verdicts.
	const p = join(tmpdir(), `booth-verify-strip-${crypto.randomUUID()}.db`);
	db.exec(`INSERT INTO grid_verdict (track_id, file_id, diff, verdict) VALUES ('t', 'f', 'tempo', 'booth')`);
	db.exec(`VACUUM INTO '${p}'`);
	stripLocalOnly(p);
	const snap = new Database(p);
	assert((snap.prepare(`SELECT COUNT(*) n FROM grid_verdict`).get() as { n: number }).n === 0, 'snapshot has no verdicts');
	assert((snap.prepare(`SELECT COUNT(*) n FROM source_facets`).get() as { n: number }).n > 0, 'snapshot keeps everything else');
	snap.close();
	const empty = join(tmpdir(), `booth-verify-strip-${crypto.randomUUID()}.db`);
	new Database(empty).close();
	stripLocalOnly(empty);
	assert(true, 'a snapshot without the table is fine');
}

if (failures) {
	console.error(`\n${failures} failure(s)`);
	process.exit(1);
}
console.log('\nall ok');
