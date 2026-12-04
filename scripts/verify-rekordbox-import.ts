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
import { collate } from '../src/lib/server/library/collate';
import { boothCueRowsFor, saveBoothCues } from '../src/lib/server/grid/cues';
import { importRekordboxCues } from '../src/lib/server/grid/importCues';
import { deckTrack } from '../src/lib/server/deck/deckData';
import { factsForTrack } from '../src/lib/server/takeover/engine';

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

// ---- Task 3: cues come over as an imported set, by choice ----
{
	const cdb = new Database(':memory:');
	runMigrations(cdb);
	const names = ['a', 'b', 'c'];
	collate(cdb, 'local', {
		releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
		tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: `/nowhere/${k}.mp3`, releaseExternalId: 'alb' })),
	});
	for (const k of names) cdb.prepare(`INSERT INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, `/nowhere/${k}.mp3`);
	const tid = Object.fromEntries((cdb.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
	const SHIFT = 45;
	const run = (enabled = true, dryRun = false) => importRekordboxCues(cdb, { enabled, dryRun, shiftOf: () => SHIFT });
	const setFacet = (t: string, cues: unknown[] | null) => {
		cdb.prepare(`DELETE FROM source_facets WHERE entity_kind = 'track' AND entity_id = ? AND source = 'rekordbox' AND key = 'cues'`).run(tid[t]);
		if (cues) cdb.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'cues', ?)`).run(tid[t], JSON.stringify(cues));
	};
	const rows = (k: string) => boothCueRowsFor(cdb, [{ id: `f-${k}`, fingerprint: null }]).get(`f-${k}`);
	const count = () => (cdb.prepare(`SELECT COUNT(*) n FROM cue_set`).get() as { n: number }).n;
	const rb = [
		{ start: 10, num: 0, name: 'Drop', rgb: [230, 40, 40] },
		{ start: 30.5, num: -1, name: 'Mem' },
		{ start: 40, end: 48, num: -1, name: 'Loop' },
	];
	setFacet('a', rb);

	// Deck before any import: no choices saved, so rekordbox's raw cues still show.
	assert(deckTrack(cdb, tid.a)!.cueSource === 'rekordbox' && deckTrack(cdb, tid.a)!.cues.length === 3, "no choices: the deck shows rekordbox's cues from the facets");

	let r = run(true, true);
	assert(r.added === 1 && count() === 0, `dry run counts without writing (${JSON.stringify(r)})`);
	r = run();
	const a1 = rows('a')!;
	assert(r.added === 1 && r.updated === 0 && r.removed === 0 && r.keptMine === 0, `first import adds one set (${JSON.stringify(r)})`);
	assert(a1.origin === 'imported' && !!a1.importKey && a1.cues.length === 3 && a1.cues[0].ms === 10_000 - SHIFT, 'imported set, keyed, shifted');
	assert(a1.cues[1].rgb === null && a1.cues.find((c) => c.name === 'Loop')!.end === 48_000 - SHIFT, 'memory cue uncoloured, loop keeps its end');
	r = run();
	assert(r.added === 0 && r.updated === 0 && r.removed === 0, 'same facet again: nothing changes');
	assert((cdb.prepare(`SELECT COUNT(*) n FROM owned_write`).get() as { n: number }).n === 0, 'an import queues no tag writes');
	assert(!readFileSync('src/lib/server/grid/importCues.ts', 'utf8').includes('ownedWrites'), 'the cue import never reaches the write queue');

	// Mine is never touched.
	saveBoothCues(cdb, { id: 'f-b', fingerprint: null }, [{ num: 0, ms: 777, name: 'Mine', rgb: null }]);
	setFacet('b', rb);
	r = run();
	assert(r.keptMine === 1 && rows('b')!.origin === 'mine' && rows('b')!.cues[0].name === 'Mine', 'a set that is mine is kept');

	// Unticking cues removes imported sets and keeps mine; ticking again brings them back.
	r = run(false, true);
	assert(r.removed === 1 && !!rows('a'), `dry run of unticking counts the removal, writes nothing (${JSON.stringify(r)})`);
	r = run(false);
	assert(r.removed === 1 && r.added === 0 && !rows('a') && rows('b')!.cues[0].name === 'Mine', 'cues unticked: imported set removed, mine stays');
	r = run(true);
	assert(r.added === 1 && rows('a')?.origin === 'imported' && rows('b')!.cues[0].name === 'Mine', 'ticked again: imported set back, mine still there');

	// A cuesByTrack map stands in for the stored facets (the preview of a new export).
	r = importRekordboxCues(cdb, { enabled: true, dryRun: true, shiftOf: () => SHIFT, cuesByTrack: new Map([[tid.a, JSON.stringify([...rb, { start: 50, num: 2, name: 'New' }])], [tid.c, JSON.stringify(rb)]]) });
	assert(r.updated === 1 && r.added === 1 && rows('a')!.cues.length === 3 && !rows('c'), `cuesByTrack: counts against the given cues (${JSON.stringify(r)})`);

	// The tag carries only a set that is mine.
	const deckTag = (k: string) => factsForTrack(cdb, tid[k]).deck;
	assert(!deckTag('a')?.includes('"c"'), `an imported set never reaches the file's tag (${deckTag('a')})`);
	assert(!!deckTag('b')?.includes('"c"'), `a set that is mine does (${deckTag('b')})`);

	// Deck: an imported set shows; with cues:false after an import, no facet fallback.
	assert(deckTrack(cdb, tid.a)!.cues.length === 3, 'the deck shows the imported set');
	saveImportChoices(cdb, { grids: false, cues: false, cuesGrid: true });
	run(false);
	assert(deckTrack(cdb, tid.a)!.cues.length === 0 && deckTrack(cdb, tid.a)!.cueSource === null, "cues unticked: the deck shows no cues, not rekordbox's facets");
	cdb.exec('DELETE FROM rekordbox_choice');
}

// Two tracks on the same audio with different rekordbox cues: one decision for the audio, stable across imports.
{
	const ddb = new Database(':memory:');
	runMigrations(ddb);
	collate(ddb, 'local', {
		releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
		tracks: ['b', 'a'].map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: `/nowhere/${k}.mp3`, releaseExternalId: 'alb' })),
	});
	ddb.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-b', '/nowhere/b.mp3', 'fp-dup'), ('f-a', '/nowhere/a.mp3', 'fp-dup')`).run();
	const tid = Object.fromEntries((ddb.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
	const facet = (k: string, cues: unknown[]) =>
		ddb.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'cues', ?)`).run(tid[k], JSON.stringify(cues));
	facet('a', [{ start: 10, num: 0, name: 'A' }]);
	facet('b', [{ start: 20, num: 0, name: 'B' }, { start: 30, num: 1, name: 'B2' }]);
	const cues = () => importRekordboxCues(ddb, { enabled: true, shiftOf: () => 0 });
	const c1 = cues();
	const sets = () => ddb.prepare(`SELECT file_id, cues FROM cue_set`).all() as { file_id: string; cues: string }[];
	assert(c1.added === 1 && sets().length === 1 && sets()[0].file_id === 'f-a' && JSON.parse(sets()[0].cues)[0].name === 'A', `shared audio: one cue set, from the lowest file id (${JSON.stringify(c1)})`);
	for (const pass of ['second', 'third']) {
		const c = cues();
		assert(c.added === 0 && c.updated === 0 && c.removed === 0, `shared audio: a ${pass} cue import changes nothing (${JSON.stringify(c)})`);
	}
}

if (failures) {
	console.error(`\n${failures} failure(s)`);
	process.exit(1);
}
console.log('\nall ok');
