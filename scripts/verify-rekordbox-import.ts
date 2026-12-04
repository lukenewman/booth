// rekordbox import with two choices (BOO-146): storage, precedence, cues, comparisons, import on request.
// Made-up tracks only, in-memory databases.
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { hasTable } from '../src/lib/server/db/hasTable';
import { DEFAULT_CHOICES, hasUsableCues, readImportChoices, rekordboxGridTracks, saveImportChoices, usesRekordboxGrid } from '../src/lib/server/grid/rekordboxChoice';
import { stripLocalOnly } from '../src/lib/server/cloud/snapshotStrip';
import { collate } from '../src/lib/server/library/collate';
import { boothCueRowsFor, clearBoothCues, saveBoothCues } from '../src/lib/server/grid/cues';
import { importRekordboxCues, restoreImportedCues } from '../src/lib/server/grid/importCues';
import { deckTrack } from '../src/lib/server/deck/deckData';
import { factsForTrack } from '../src/lib/server/takeover/engine';
import { compareOne, comparisonCounts, refreshComparisons } from '../src/lib/server/grid/compareStore';
import { boothCandidate } from '../src/lib/server/deck/deckData';
import { clearRekordboxFacts, lastRekordboxImport } from '../src/lib/server/library/rekordbox';
import { previewRekordboxImport, runRekordboxImport, UnreadableExport } from '../src/lib/server/library/rekordboxImport';
import { playingFile } from '../src/lib/server/grid/edits';
import { nextDisagreeing, saveVerdict, tally, verdictFor } from '../src/lib/server/grid/verdicts';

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
	assert(hasUsableCues('[{"num":-1,"start":1}]') && hasUsableCues('[{"num":7,"start":1}]'), 'a memory cue or pad H counts as cues');
	assert(!hasUsableCues('[{"num":8,"start":1}]') && !hasUsableCues('[]') && !hasUsableCues('not json') && !hasUsableCues(null), 'BOO-215: pads past H only, none, or a broken facet: no cues');

	// Per track from the facets.
	const facet = (t: string, key: string, value = key === 'cues' ? '[{"num":0,"start":1}]' : '[]') =>
		db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', ?, ?)`).run(t, key, value);
	facet('both', 'grid'); facet('both', 'cues'); facet('gridonly', 'grid'); facet('cuesonly', 'cues');
	facet('padI', 'grid'); facet('padI', 'cues', '[{"num":8,"start":1}]');
	db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', 'other', 'booth', 'grid', '[]')`).run();
	saveImportChoices(db, C);
	let s = rekordboxGridTracks(db, ['both', 'gridonly', 'cuesonly', 'other', 'padI']);
	assert(s.size === 1 && s.has('both'), `cues + sub-option: only the track with grid and cues, not one whose cues are all past pad H (${[...s]})`);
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
	assert(deckTrack(cdb, tid.a)!.cueSource === 'rekordbox' && deckTrack(cdb, tid.b)!.cueSource === 'booth', 'BOO-215: an imported set still reads as rekordbox’s; mine as Booth’s');

	// BOO-215: undoing the first edit to an imported set brings the imported set back, not a copy that is mine.
	saveImportChoices(cdb, { grids: false, cues: true, cuesGrid: true });
	const keyBefore = rows('a')!.importKey;
	saveBoothCues(cdb, { id: 'f-a', fingerprint: null }, [{ num: 0, ms: 1, name: 'Edit', rgb: null }]);
	clearBoothCues(cdb, { id: 'f-a', fingerprint: null });
	const restored = restoreImportedCues(cdb, { id: 'f-a', path: '/nowhere/a.mp3', present: 0, fingerprint: null }, [tid.a]);
	assert(restored && rows('a')?.origin === 'imported' && rows('a')!.cues.length === 3, 'undo: the imported set is back');
	assert(rows('a')!.importKey === `${keyBefore}:unshifted`, `undo with the offset unknown (file missing, never analysed): marked to be written again (${rows('a')!.importKey})`);
	r = run(true, true);
	assert(r.updated === 1, `that set counts as changed while the offset can be worked out (${JSON.stringify(r)})`);
	r = run();
	assert(r.updated === 1 && rows('a')!.importKey === keyBefore && rows('a')!.cues[0].ms === 10_000 - SHIFT, `the next import writes it with the offset, under the plain key (${JSON.stringify(r)})`);
	clearBoothCues(cdb, { id: 'f-c', fingerprint: null });
	assert(!restoreImportedCues(cdb, { id: 'f-c', path: '/nowhere/c.mp3', present: 1, fingerprint: null }, [tid.c]), 'undo on a track rekordbox gave no cues: nothing to bring back');
	saveImportChoices(cdb, { grids: false, cues: false, cuesGrid: true });
	assert(!restoreImportedCues(cdb, { id: 'f-a', path: '/nowhere/a.mp3', present: 0, fingerprint: null }, [tid.a]), 'undo with cues unticked: nothing brought back');

	// BOO-215: a missing, never-analysed file's set is marked, and stays as it is while the offset is still unknown.
	cdb.prepare(`UPDATE audio_file SET present = 0 WHERE id = 'f-c'`).run();
	setFacet('c', rb);
	importRekordboxCues(cdb, { enabled: true, shiftOf: () => null });
	assert(rows('c')!.importKey!.endsWith(':unshifted') && rows('c')!.cues[0].ms === 10_000, 'missing file: written without the offset and marked');
	r = run(true, true);
	assert(r.updated === 0 && r.added === 0, `still missing: an import would change nothing (${JSON.stringify(r)})`);
	cdb.prepare(`UPDATE audio_file SET present = 1 WHERE id = 'f-c'`).run();
	r = run();
	assert(r.updated === 1 && !rows('c')!.importKey!.endsWith(':unshifted') && rows('c')!.cues[0].ms === 10_000 - SHIFT, `back: the next import puts the offset in (${JSON.stringify(r)})`);
	setFacet('c', null);
	run();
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

// ---- Task 4: a stored comparison per track both have analysed ----
{
	const cdb = new Database(':memory:');
	runMigrations(cdb);
	const names = ['dis', 'agr', 'var', 'raw'];
	collate(cdb, 'local', {
		releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
		tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: `/nowhere/${k}.mp3`, releaseExternalId: 'alb' })),
	});
	for (const k of names) cdb.prepare(`INSERT INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, `/nowhere/${k}.mp3`);
	const tid = Object.fromEntries((cdb.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
	const stored = { periodMs: 500, offsetMs: 120, barPhase: 1, shiftMs: 45 };
	for (const k of ['dis', 'agr', 'var']) {
		cdb.prepare(`INSERT INTO file_analysis (file_id, version, status, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform, analysed_at) VALUES (?, 1, 'ok', 200000, 120, 500, 120, 1, 45, 0, '2026-01-01T00:00:00.000Z')`).run(`f-${k}`);
	}
	const setFacet = (t: string, key: string, v: unknown | null) => {
		cdb.prepare(`DELETE FROM source_facets WHERE entity_kind = 'track' AND entity_id = ? AND source = 'rekordbox' AND key = ?`).run(tid[t], key);
		if (v) cdb.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', ?, ?)`).run(tid[t], key, JSON.stringify(v));
	};
	const booth = boothCandidate(stored, 200000)!;
	const agreeing = { start: (booth.firstBeatMs + stored.shiftMs) / 1000, bpm: booth.bpm, beat: booth.firstBeatInBar };
	setFacet('dis', 'grid', [{ start: 0.2, bpm: 128, beat: 1 }]);
	setFacet('dis', 'cues', [{ start: 10, num: 0, name: '', rgb: [1, 2, 3] }]);
	setFacet('agr', 'grid', [agreeing]);
	setFacet('var', 'grid', [agreeing, { start: 100.2, bpm: 90, beat: 1 }]);
	setFacet('raw', 'grid', [{ start: 0, bpm: 120, beat: 1 }]);
	const get = (k: string) => cdb.prepare(`SELECT * FROM grid_compare WHERE track_id = ?`).get(tid[k]) as Record<string, number | string | null> | null;

	// compareOne on its own: the same answer the stored row gets.
	const one = compareOne(cdb, playingFile(cdb, tid.dis)!, tid.dis, [{ start: 0.2, bpm: 128, beat: 1 }] as never);
	assert(one?.diff === 'tempo' && one.boothBpm === 120 && one.rekordboxBpm === 128, `compareOne: tempo (${JSON.stringify(one)})`);
	assert(compareOne(cdb, playingFile(cdb, tid.raw)!, tid.raw, [{ start: 0, bpm: 120, beat: 1 }] as never) === null, 'compareOne: no Booth grid, null');

	let r = refreshComparisons(cdb);
	assert(r.compared === 3 && r.changed === 3, `three analysed tracks compared (${JSON.stringify(r)})`);
	const d = get('dis')!;
	assert(d.diff === 'tempo' && d.has_cues === 1 && d.file_id === 'f-dis' && d.analysed_at === '2026-01-01T00:00:00.000Z' && !!d.rekordbox_key, `disagreeing pair: tempo (${d.diff})`);
	assert(d.booth_bpm === 120 && d.rekordbox_bpm === 128 && !('tempo_centi' in d), 'both tempos stored, no adopted grid');
	assert(get('agr')!.diff === 'agree' && get('agr')!.has_cues === 0 && get('agr')!.aligned === 1, 'agreeing pair: agree');
	assert(get('var')!.diff === 'variable', 'tempo changing partway: variable');
	assert(!get('raw'), 'unanalysed track has no row');
	assert(JSON.stringify(comparisonCounts(cdb)) === JSON.stringify({ total: 4, compared: 3, disagree: 2 }), `counts: agree isn't a disagreement (${JSON.stringify(comparisonCounts(cdb))})`);

	r = refreshComparisons(cdb);
	assert(r.compared === 3 && r.changed === 0, 'nothing changed: nothing recomputed');
	cdb.prepare(`UPDATE grid_compare SET diff = 'offset' WHERE track_id = ?`).run(tid.agr);
	r = refreshComparisons(cdb);
	assert(r.changed === 0 && get('agr')!.diff === 'offset', 'an unchanged key and analysis time leave the row alone');
	setFacet('agr', 'grid', [{ ...agreeing, bpm: 121 }]);
	r = refreshComparisons(cdb, { trackIds: [tid.dis] });
	assert(r.compared === 1 && r.changed === 0 && get('agr')!.diff === 'offset', 'a scoped refresh reads and touches only its own tracks');
	r = refreshComparisons(cdb, { trackIds: [tid.agr] });
	assert(r.changed === 1 && get('agr')!.diff !== 'offset', 'a changed facet recomputes that track');
	cdb.prepare(`UPDATE file_analysis SET analysed_at = '2026-02-02T00:00:00.000Z' WHERE file_id = 'f-dis'`).run();
	r = refreshComparisons(cdb, { fileIds: ['f-dis'] });
	assert(r.changed === 1 && get('dis')!.analysed_at === '2026-02-02T00:00:00.000Z', 'a new analysis recomputes, scoped by file');
	setFacet('dis', 'cues', null);
	refreshComparisons(cdb);
	assert(get('dis')!.has_cues === 0, 'has_cues follows the cue facet');
	setFacet('dis', 'grid', null);
	r = refreshComparisons(cdb);
	assert(!get('dis') && r.compared === 2, 'facet removed: row gone');
	cdb.prepare(`UPDATE file_analysis SET status = 'failed' WHERE file_id = 'f-var'`).run();
	refreshComparisons(cdb);
	assert(!get('var'), 'analysis no longer ok: row gone');

	// Disconnect: no comparisons, no imported sets; a set that is mine stays.
	refreshComparisons(cdb);
	saveBoothCues(cdb, { id: 'f-agr', fingerprint: null }, [{ num: 0, ms: 1, name: 'Mine', rgb: null }]);
	saveBoothCues(cdb, { id: 'f-raw', fingerprint: null }, [{ num: 0, ms: 1, name: 'Imp', rgb: null }], 'imported', 'k');
	clearRekordboxFacts(cdb);
	assert((cdb.prepare(`SELECT COUNT(*) n FROM grid_compare`).get() as { n: number }).n === 0, 'disconnect: no comparison rows');
	assert(!boothCueRowsFor(cdb, [{ id: 'f-raw', fingerprint: null }]).get('f-raw'), 'disconnect: imported set gone');
	assert(boothCueRowsFor(cdb, [{ id: 'f-agr', fingerprint: null }]).get('f-agr')?.cues[0].name === 'Mine', 'disconnect: your set stays');
}

// ---- Task 5: import on request, with a preview ----
{
	const dir = mkdtempSync(join(tmpdir(), 'booth-verify-rbimport-'));
	const xmlPath = join(dir, 'rekordbox.xml');
	const url = (path: string) => 'file://localhost' + path.split('/').map(encodeURIComponent).join('/');
	const fp = (k: string) => join(dir, `${k}.mp3`);
	const idb = new Database(':memory:');
	runMigrations(idb);
	const names = ['a', 'b', 'c'];
	collate(idb, 'local', {
		releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
		tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: fp(k), releaseExternalId: 'alb' })),
	});
	for (const k of names) idb.prepare(`INSERT INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, fp(k));
	for (const k of ['a', 'b']) {
		idb.prepare(`INSERT INTO file_analysis (file_id, version, status, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform, analysed_at) VALUES (?, 1, 'ok', 200000, 120, 500, 120, 1, 45, 0, '2026-01-01T00:00:00.000Z')`).run(`f-${k}`);
	}
	const booth = boothCandidate({ periodMs: 500, offsetMs: 120, barPhase: 1, shiftMs: 45 }, 200000)!;
	const agreeStart = ((booth.firstBeatMs + 45) / 1000).toFixed(3);
	// a: cues, a grid at another tempo; b: a grid that agrees, no cues; c: cues, no grid; d: not in Booth.
	writeFileSync(xmlPath, `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <PRODUCT Name="rekordbox" Version="7.2.14" Company="AlphaTheta"/>
  <COLLECTION Entries="4">
    <TRACK TrackID="1" Name="a" Artist="Artist" AverageBpm="128.00" Location="${url(fp('a'))}">
      <TEMPO Inizio="0.200" Bpm="128.00" Metro="4/4" Battito="1"/>
      <POSITION_MARK Name="Drop" Type="0" Start="10.000" Num="0" Red="230" Green="40" Blue="40"/>
    </TRACK>
    <TRACK TrackID="2" Name="b" Artist="Artist" AverageBpm="${booth.bpm.toFixed(2)}" Location="${url(fp('b'))}">
      <TEMPO Inizio="${agreeStart}" Bpm="${booth.bpm.toFixed(2)}" Metro="4/4" Battito="${booth.firstBeatInBar}"/>
    </TRACK>
    <TRACK TrackID="3" Name="c" Artist="Artist" AverageBpm="0.00" Location="${url(fp('c'))}">
      <POSITION_MARK Name="" Type="0" Start="5.000" Num="1"/>
    </TRACK>
    <TRACK TrackID="4" Name="d" Artist="Nobody" AverageBpm="0.00" Location="${url(join(dir, 'elsewhere.mp3'))}">
    </TRACK>
  </COLLECTION>
  <PLAYLISTS><NODE Type="0" Name="ROOT" Count="0"></NODE></PLAYLISTS>
</DJ_PLAYLISTS>
`);
	const n = (sql: string) => (idb.prepare(sql).get() as { n: number }).n;
	const facets = () => n(`SELECT COUNT(*) n FROM source_facets WHERE source = 'rekordbox'`);
	const sets = () => n(`SELECT COUNT(*) n FROM cue_set`);

	let p = previewRekordboxImport(idb, xmlPath);
	assert(!p.saved && JSON.stringify(p.choices) === JSON.stringify(DEFAULT_CHOICES), `fresh connection: defaults, not saved (${JSON.stringify(p.choices)})`);
	assert(p.entries === 4 && p.matched === 3 && p.unmatchedCount === 1 && p.cueSets.added === 2 && p.cueSets.changed === 0, `preview counts (${JSON.stringify(p)})`);
	assert(p.grids.compared === 2 && p.grids.disagree === 1, `preview compares grids (${JSON.stringify(p.grids)})`);
	assert(!!p.modifiedAt && p.path === xmlPath, 'preview says which export and when');
	assert(facets() === 0 && sets() === 0 && n(`SELECT COUNT(*) n FROM grid_compare`) === 0, 'a preview writes nothing');

	const tidI = Object.fromEntries((idb.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((x) => [x.title, x.id]));
	const probed: string[] = [];
	const deps = { shiftMs: async (path: string) => (probed.push(path), 30) };
	const r = await runRekordboxImport(idb, xmlPath, DEFAULT_CHOICES, deps);
	// The offset for a file Booth hasn't analysed is worked out up front, off the database (no sync ffprobe in the write).
	assert(probed.length === 1 && probed[0] === fp('c'), `only the unanalysed cued file is probed (${JSON.stringify(probed)})`);
	const cSet = boothCueRowsFor(idb, [{ id: 'f-c', fingerprint: null }]).get('f-c');
	assert(cSet?.cues[0].ms === 5000 - 30, `its imported cues use that offset (${JSON.stringify(cSet?.cues)})`);
	// The tag's tempo doesn't follow the import choices (no wave of tag rewrites): your edit, then Booth's analysis.
	assert(rekordboxGridTracks(idb, [tidI.a]).has(tidI.a), "scenario: rekordbox's grid in use for a");
	assert(factsForTrack(idb, tidI.a).bpm === 120, `the tag keeps Booth's tempo (${factsForTrack(idb, tidI.a).bpm})`);
	assert(r.matched === 3 && r.cues.added === 2 && facets() > 0 && sets() === 2, `run: facets and imported sets (${JSON.stringify(r)})`);
	assert(JSON.stringify(readImportChoices(idb)) === JSON.stringify(DEFAULT_CHOICES), 'run saves the choices');
	const last = lastRekordboxImport(idb);
	assert(!!last && 'matched' in last && last.matched === 3 && !!last.at, `last import is this run (${JSON.stringify(last)})`);
	assert(n(`SELECT COUNT(*) n FROM grid_compare`) === 2, 'run refreshes the comparisons');
	assert(n(`SELECT COUNT(*) n FROM owned_write`) === 0, 'an import queues no tag writes');

	p = previewRekordboxImport(idb, xmlPath);
	assert(p.saved && p.cueSets.added === 0 && p.cueSets.changed === 0, `after the run: saved, nothing new (${JSON.stringify(p.cueSets)})`);

	// A bad export: nothing saved, nothing imported (Review Focus 3).
	const before = facets();
	let threw = false;
	try { await runRekordboxImport(idb, join(dir, 'gone.xml'), { grids: true, cues: false, cuesGrid: true }, deps); } catch { threw = true; }
	assert(threw && JSON.stringify(readImportChoices(idb)) === JSON.stringify(DEFAULT_CHOICES) && facets() === before && sets() === 2, 'missing export: throws, choices and facts unchanged');
	writeFileSync(join(dir, 'other.xml'), '<?xml version="1.0"?><plist><dict/></plist>');
	threw = false;
	try { await runRekordboxImport(idb, join(dir, 'other.xml'), { grids: true, cues: false, cuesGrid: true }, deps); } catch { threw = true; }
	assert(threw && readImportChoices(idb)!.grids === false && facets() === before, 'not an export: throws, nothing saved');
	// A failure partway through the write leaves nothing of the run behind.
	const lastBefore = JSON.stringify(lastRekordboxImport(idb));
	idb.exec(`CREATE TEMP TRIGGER no_sets BEFORE DELETE ON cue_set BEGIN SELECT RAISE(ABORT, 'boom'); END`);
	threw = false;
	try { await runRekordboxImport(idb, xmlPath, { grids: true, cues: false, cuesGrid: true }, deps); } catch { threw = true; }
	idb.exec(`DROP TRIGGER no_sets`);
	assert(threw && readImportChoices(idb)!.grids === false && sets() === 2 && JSON.stringify(lastRekordboxImport(idb)) === lastBefore, 'a failed run: choices, cue sets and last import unchanged');
	let kind = '';
	try { await runRekordboxImport(idb, join(dir, 'gone.xml'), DEFAULT_CHOICES, deps); } catch (e) { kind = e instanceof UnreadableExport ? 'unreadable' : 'other'; }
	assert(kind === 'unreadable', 'a missing export is told apart from other failures');

	// Library syncs never read the export.
	const syncSrc = readFileSync('src/lib/server/library/sync_run.ts', 'utf8');
	assert(!/importRekordbox|readRekordboxCollection|clearRekordboxFacts|rekordboxXmlPath/.test(syncSrc), 'the library sync no longer reads or clears rekordbox');
	const connectSrc = readFileSync('src/routes/api/setup/rekordbox/+server.ts', 'utf8');
	assert(!connectSrc.includes('runFreshSync'), 'connecting no longer starts a sync');

	// Disconnect and reconnect (Review Focus 4).
	clearRekordboxFacts(idb);
	p = previewRekordboxImport(idb, xmlPath);
	assert(p.saved && JSON.stringify(p.choices) === JSON.stringify(DEFAULT_CHOICES), 'reconnect: last choices prefill');
	assert(p.cueSets.added === 2 && n(`SELECT COUNT(*) n FROM grid_compare`) === 0 && sets() === 0, `reconnect: every cued track counts again, no stale rows (${JSON.stringify(p.cueSets)})`);
}

// ---- Task 7: dev-only grid accuracy check ----
{
	const vdb = new Database(':memory:');
	runMigrations(vdb);
	const kinds: [string, string][] = [['t1', 'tempo'], ['t2', 'tempo'], ['o1', 'offset'], ['b1', 'bar1'], ['a1', 'agree']];
	collate(vdb, 'local', {
		releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
		tracks: kinds.map(([k], i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: `/nowhere/${k}.mp3`, releaseExternalId: 'alb' })),
	});
	for (const [k] of kinds) vdb.prepare(`INSERT INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, `/nowhere/${k}.mp3`);
	const tid = Object.fromEntries((vdb.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
	for (const [k, diff] of kinds) {
		vdb.prepare(`INSERT INTO grid_compare (track_id, file_id, analysed_at, rekordbox_key, diff, aligned, booth_bpm, rekordbox_bpm, has_cues) VALUES (?, ?, 'x', 'k', ?, 0.5, 120, 121, 0)`).run(tid[k], `f-${k}`, diff);
	}
	assert(verdictFor(vdb, tid.t1) === null, 'no verdict yet');
	saveVerdict(vdb, tid.t1, 'booth');
	const row = vdb.prepare(`SELECT file_id, diff, verdict FROM grid_verdict WHERE track_id = ?`).get(tid.t1) as { file_id: string; diff: string; verdict: string };
	assert(verdictFor(vdb, tid.t1) === 'booth' && row.file_id === 'f-t1' && row.diff === 'tempo', `verdict saved with file and diff (${JSON.stringify(row)})`);
	saveVerdict(vdb, tid.t1, 'rekordbox');
	assert(verdictFor(vdb, tid.t1) === 'rekordbox', 'saving again replaces');
	let bad = false;
	try { saveVerdict(vdb, tid.t1, 'maybe' as never); } catch { bad = true; }
	assert(bad, 'an unknown verdict is refused');

	// Only tempo has verdicts: the next pick is another kind, never agree, never judged.
	for (let i = 0; i < 20; i++) {
		const next = nextDisagreeing(vdb, () => i / 20);
		assert(next !== null && next !== tid.a1 && next !== tid.t1 && next !== tid.t2, `pick ${i}: another kind (${next})`);
	}
	assert(nextDisagreeing(vdb, () => 0) === tid.b1, 'ties between kinds go by name (bar1 before offset)');
	saveVerdict(vdb, tid.b1, 'both_wrong');
	saveVerdict(vdb, tid.o1, 'cant_tell');
	assert(nextDisagreeing(vdb) === tid.t2, 'the only unjudged disagreeing track');
	saveVerdict(vdb, tid.t2, 'booth');
	assert(nextDisagreeing(vdb) === null, 'nothing left');

	const tl = tally(vdb);
	const tempo = tl.find((r) => r.diff === 'tempo')!;
	assert(tempo.booth === 1 && tempo.rekordbox === 1 && tempo.remaining === 0, `tally per kind (${JSON.stringify(tempo)})`);
	assert(tl.find((r) => r.diff === 'bar1')!.both_wrong === 1 && tl.find((r) => r.diff === 'offset')!.cant_tell === 1, 'tally counts each verdict');
	assert(!tl.some((r) => r.diff === 'agree'), 'agree is not tallied');
	vdb.prepare(`INSERT INTO grid_compare (track_id, file_id, analysed_at, rekordbox_key, diff, aligned, booth_bpm, rekordbox_bpm, has_cues) VALUES ('tx', 'f-x', 'x', 'k', 'drift', 0.5, 120, 121, 0)`).run();
	assert(tally(vdb).find((r) => r.diff === 'drift')!.remaining === 1, 'remaining counts unjudged rows');
	// BOO-215: t2 was judged as tempo; after a new analysis it's an offset, so its verdict counts there.
	vdb.prepare(`UPDATE grid_compare SET diff = 'offset' WHERE track_id = ?`).run(tid.t2);
	const moved = tally(vdb);
	assert(moved.find((r) => r.diff === 'tempo')!.booth === 0 && moved.find((r) => r.diff === 'offset')!.booth === 1, `a verdict counts under the track's kind now (${JSON.stringify(moved)})`);
	vdb.prepare(`DELETE FROM grid_compare WHERE track_id = ?`).run(tid.t2);
	assert(tally(vdb).find((r) => r.diff === 'tempo')!.booth === 1, 'no comparison any more: under the kind it was judged at');
	vdb.prepare(`UPDATE grid_compare SET diff = 'agree' WHERE track_id = ?`).run(tid.b1);
	assert(!tally(vdb).some((r) => r.diff === 'bar1' && r.both_wrong), 'a track that now agrees drops out of the tally');
}

if (failures) {
	console.error(`\n${failures} failure(s)`);
	process.exit(1);
}
console.log('\nall ok');
