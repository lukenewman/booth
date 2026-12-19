// The weekly usage report (BOO-243): rounding and buckets, what an empty and a
// full library report, that nothing private can be in it, and the checker both
// ends use.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { applyPragmas } from '../src/lib/server/db/pragmas';
import { collectReport, type CollectInput } from '../src/lib/server/usage/collect';
import { checkReport, movedBucket, reportText, round2, tookBucket, tracksBucket, MAX_RUNS, type UsageReport } from '../src/lib/usageReport';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const eq = (got: unknown, want: unknown, m: string) => assert(JSON.stringify(got) === JSON.stringify(want), `${m}${JSON.stringify(got) === JSON.stringify(want) ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);

// --- Rounding and buckets ---
eq([4180, 37, 0, 152, 12.34].map(round2), [4200, 37, 0, 150, 12], 'two significant figures');
eq([59_999, 60_000, 4 * 3_600_000].map(tookBucket), ['<1m', '1-5m', '4h+'], 'time edges');
eq([300_000, 900_000, 3_600_000].map(tookBucket), ['5-15m', '15-60m', '1-4h'], 'the time edges between');
eq([0, 1, 1e9, 1e11].map(movedBucket), ['none', '<1GB', '1-10GB', '100GB+'], 'size edges');
eq([1e10 - 1, 1e10].map(movedBucket), ['1-10GB', '10-100GB'], 'the size edges between');
eq([0, 10, 11, 1000, 1001].map(tracksBucket), ['0', '1-10', '11-50', '201-1000', '1000+'], 'track edges');
eq([50, 51, 200, 201].map(tracksBucket), ['11-50', '51-200', '51-200', '201-1000'], 'the track edges between');

// --- Collecting ---
const open = () => {
	const db = new Database(':memory:');
	applyPragmas(db);
	runMigrations(db);
	return db;
};
const ID = '7d4c1f52-6a0e-4b3c-9f7e-2a1b3c4d5e6f';
const input = (over: Partial<CollectInput> = {}): CollectInput => ({
	id: ID,
	now: new Date('2026-12-19T15:00:00Z'),
	booth: '0.9.0',
	macos: '15.2',
	chip: 'apple',
	connected: { itunes: false, discogs: false, rekordbox: false, bandcamp: false },
	analysis: { scope: 'requested', mode: 'normal', batteryOverride: false },
	...over,
});

const empty = collectReport(open(), input());
assert(checkReport(empty) !== null, 'an empty library still makes a report that passes its own check');
eq(empty.week, { from: '2026-12-12', to: '2026-12-19' }, 'the week is the seven whole days before today');
eq([empty.analysis.files, empty.analysis.typicalSeconds, empty.analysis.slowestSeconds], [0, null, null], 'no analysis: no times');
eq(empty.sources, { itunes: null, discogs: null, rekordbox: null, bandcamp: null, folders: null }, 'no source connected');
eq(collectReport(open(), input({ now: new Date('2026-12-19T23:59:59Z') })).week, empty.week, 'the week holds still all day');

const P = 'ZZPRIVATE';
const db = open();
const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);
run(`INSERT INTO artist (id, name) VALUES ('ar', ?)`, `${P} artist`);
run(`INSERT INTO release (id, title, artist_id, label, catno, country) VALUES ('r1', ?, 'ar', ?, ?, ?)`, `${P} release`, P, P, P);
for (let i = 0; i < 152; i++) run(`INSERT INTO track (id, title, artist_id, album, release_id) VALUES (?, ?, 'ar', ?, 'r1')`, `t${i}`, `${P} track ${i}`, P);
// Five tracks with a file: two Booth's own (one a copy), two left in place, one whose file is missing.
for (let i = 0; i < 5; i++) {
	run(`INSERT INTO audio_file (id, path, tags, present, ownership, copy_of) VALUES (?, ?, ?, ?, ?, ?)`, `f${i}`, `/${P}/${i}.mp3`, P, i === 4 ? 0 : 1, i === 0 ? 'booth' : 'in_place', i === 1 ? 'f0' : null);
	run(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'test')`, `t${i}`, `f${i}`);
}
for (const id of ['p1', 'p2']) run(`INSERT INTO playlist (id, name) VALUES (?, ?)`, id, `${P} playlist`);
run(`INSERT INTO folder_source (id, path) VALUES ('fs1', ?), ('fs2', ?)`, `/${P}/one`, `/${P}/two`);
run(`INSERT INTO source_state (source, last_synced_at, last_summary) VALUES ('local', '2026-12-19T03:00:00.000Z', ?), ('discogs', '2026-12-10T15:00:00.000Z', ?)`, P, P);

const finding = (id: string, kind: string, state: string, raised: string, settled: string | null = null, files = [`${P}-${id}`], cleared: string | null = null) =>
	run(`INSERT INTO finding (id, kind, subject_key, file_ids, state, raised_at, settled_at, detail, resolution, cleared_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, kind, `${P}${id}`, JSON.stringify(files), state, raised, settled, P, P, cleared);
finding('m1', 'missing', 'open', '2026-12-12T00:00:00.000Z', null, ['a', 'b']);
finding('m2', 'missing', 'open', '2026-12-11T23:59:59.999Z');
finding('m3', 'missing', 'open', '2026-12-19T00:00:00.000Z');
finding('m4', 'missing', 'cleared', '2026-12-14T00:00:00.000Z', null, undefined, '2026-12-15T00:00:00.000Z');
finding('m5', 'missing', 'cleared', '2026-11-01T00:00:00.000Z', null, undefined, '2026-12-11T23:59:59.999Z');
finding('d1', 'duplicate', 'settled', '2026-11-01T00:00:00.000Z', '2026-12-18T23:59:59.999Z');
finding('d2', 'duplicate', 'settled', '2026-11-01T00:00:00.000Z', '2026-12-19T00:00:00.000Z');

const analysed = (i: number, status: string, at: string, took: number | null) =>
	run(`INSERT INTO file_analysis (file_id, version, status, error, analysed_at, took_ms) VALUES (?, 1, ?, ?, ?, ?)`, `f${i}`, status, P, at, took);
analysed(0, 'ok', '2026-12-13T10:00:00.000Z', 1000);
analysed(1, 'ok', '2026-12-13T10:00:00.000Z', 2000);
analysed(2, 'no_pulse', '2026-12-13T10:00:00.000Z', 9000);
analysed(3, 'failed', '2026-12-13T10:00:00.000Z', null);
analysed(4, 'ok', '2026-12-01T10:00:00.000Z', 60_000);

run(`INSERT INTO backup_destination (id, kind, path, active) VALUES ('bd', 'folder', ?, 1), ('old', 'folder', ?, 0), ('cl', 'cloud', ?, 1)`, `/${P}`, `/${P}2`, `https://${P}`);
const backup = (id: string, dest: string, state: string, verify: number, started: string, finished: string, bytes: number) =>
	run(`INSERT INTO backup_run (id, destination_id, state, verify, started_at, finished_at, bytes_done, error, failed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, dest, state, verify, started, finished, bytes, P, P);
backup('b1', 'bd', 'done', 0, '2026-12-15T10:00:00.000Z', '2026-12-15T10:07:00.000Z', 2e9);
backup('b2', 'cl', 'done', 0, '2026-12-14T10:00:00.000Z', '2026-12-14T12:00:00.000Z', 0);
backup('b3', 'bd', 'failed', 0, '2026-12-15T10:00:00.000Z', '2026-12-15T10:07:00.000Z', 5);
backup('b4', 'bd', 'done', 1, '2026-12-15T10:00:00.000Z', '2026-12-15T10:07:00.000Z', 5);
backup('b5', 'bd', 'done', 0, '2026-12-01T10:00:00.000Z', '2026-12-01T10:07:00.000Z', 5);

run(`INSERT INTO stick (id, name, selection, last_result) VALUES ('s1', ?, ?, ?)`, `${P} stick`, P, P);
const sync = (id: string, outcome: string | null, finished: string | null, took: number | null, tracks: number | null) =>
	run(`INSERT INTO stick_sync (id, stick_id, started_at, finished_at, outcome, took_ms, tracks) VALUES (?, 's1', '2026-12-15T10:00:00.000Z', ?, ?, ?, ?)`, id, finished, outcome, took, tracks);
sync('y1', 'done', '2026-12-15T10:02:00.000Z', 120_000, 60);
sync('y2', 'unplugged', '2026-12-15T10:02:00.000Z', 120_000, null);
sync('y3', null, null, null, null);
sync('y4', 'done', '2026-12-01T10:02:00.000Z', 120_000, 60);

const full = collectReport(db, input({ connected: { itunes: true, discogs: true, rekordbox: true, bandcamp: true }, analysis: { scope: 'library', mode: 'fast', batteryOverride: true } }));
assert(checkReport(full) !== null, 'a full library passes the check');
eq(full.library, { tracks: 150, releases: 1, playlists: 2, withFile: 4, managed: 2, leftInPlace: 2 }, 'the library, rounded');
eq(full.sources.discogs, 'month', 'nine days ago is within a month');
eq([full.sources.itunes, full.sources.bandcamp, full.sources.folders, full.sources.rekordbox], ['day', 'day', { count: 2, synced: 'day' }, 'never'], 'one sync reads iTunes, folders and Bandcamp; rekordbox never imported');
eq(full.attention.missing, { open: 4, raised: 2, settled: 1 }, 'missing: open per file as in Settings; raised in the week; one found again in the week counts as settled');
eq(full.attention.duplicate, { open: 0, raised: 0, settled: 1 }, 'settled in the week, and not on its last midnight');
eq(full.analysis, { scope: 'library', speed: 'fast', fastOnBattery: true, files: 3, typicalSeconds: 2, slowestSeconds: 9 }, 'analysis in the week, failures left out');
eq(full.backups, { folders: 1, runs: [{ kind: 'folder', took: '5-15m', moved: '1-10GB' }, { kind: 'cloud', took: '1-4h', moved: 'none' }] }, 'finished backups only: no failures, no checks');
eq(full.sticks, { count: 1, syncs: [{ took: '1-5m', tracks: '51-200' }] }, 'finished stick syncs only');
eq([full.v, full.id, full.booth, full.macos, full.chip], [1, ID, '0.9.0', '15.2', 'apple'], 'who and what');
assert(!reportText(full).includes(P), 'nothing private is in the report');
eq(JSON.parse(reportText(full)), full, 'the text is the report');

for (let i = 0; i < 60; i++) {
	backup(`x${i}`, 'bd', 'done', 0, '2026-12-16T10:00:00.000Z', '2026-12-16T10:00:30.000Z', 1);
	sync(`z${i}`, 'done', '2026-12-16T10:02:00.000Z', 1000, 1);
}
const busy = collectReport(db, input());
eq([busy.backups.runs.length, busy.sticks.syncs.length], [MAX_RUNS, MAX_RUNS], 'at most the latest 50 of each');
assert(checkReport(busy) !== null && busy.backups.runs.every((r) => r.took === '<1m'), 'and they are the latest');

// When each source last synced.
const synced = (at: string | null) => {
	run(`UPDATE source_state SET last_synced_at = ? WHERE source = 'discogs'`, at);
	return collectReport(db, input({ connected: { itunes: false, discogs: true, rekordbox: false, bandcamp: false } })).sources.discogs;
};
eq(['2026-12-18T15:00:00.000Z', '2026-12-18T14:59:59.000Z', '2026-12-12T15:00:00.000Z', '2026-11-19T15:00:00.000Z', '2026-11-19T14:59:59.000Z', null].map(synced), ['day', 'week', 'week', 'month', 'longer', 'never'], 'synced edges');

// --- The checker ---
type Loose = Record<string, any>;
const broken = (change: (r: Loose) => void) => {
	const r = structuredClone(full) as unknown as Loose;
	change(r);
	return checkReport(r);
};
const refused: [string, (r: Loose) => void][] = [
	['an extra field at the top', (r) => (r.note = 'hi')],
	['an extra field inside', (r) => (r.library.title = 'hi')],
	['an extra field in a run', (r) => (r.backups.runs[0].path = 'hi')],
	['a missing field', (r) => delete r.chip],
	['a missing field inside', (r) => delete r.analysis.files],
	['another version', (r) => (r.v = 2)],
	['a booth version that is words', (r) => (r.booth = 'my mac')],
	['a macOS version that is words', (r) => (r.macos = 'Sequoia')],
	['an id that is not a UUID', (r) => (r.id = 'luke')],
	['a UUID with more after it', (r) => (r.id += '\n')],
	['a negative count', (r) => (r.library.tracks = -1)],
	['an infinite count', (r) => (r.library.tracks = Infinity)],
	['a count as text', (r) => (r.library.tracks = '12')],
	['part of a track', (r) => (r.library.tracks = 1.5)],
	['an unknown bucket', (r) => (r.backups.runs[0].took = 'ages')],
	['an unknown sync age', (r) => (r.sources.itunes = 'yesterday')],
	['51 runs', (r) => (r.backups.runs = Array(51).fill(r.backups.runs[0]))],
	['51 syncs', (r) => (r.sticks.syncs = Array(51).fill(r.sticks.syncs[0]))],
	['runs that are not a list', (r) => (r.backups.runs = {})],
	['a week in words', (r) => (r.week.from = 'last week')],
	['a day that does not exist', (r) => (r.week.from = '2026-02-30')],
	['a setting that is not yes or no', (r) => (r.analysis.fastOnBattery = 1)],
	['text for the seconds', (r) => (r.analysis.typicalSeconds = '2')],
];
for (const [what, change] of refused) assert(broken(change) === null, `refused: ${what}`);
assert(broken(() => {}) !== null, 'and the same report unchanged is fine');
for (const x of [null, undefined, 'report', 7, [], {}]) assert(checkReport(x) === null, `refused: ${JSON.stringify(x)}`);
const back: UsageReport | null = checkReport(JSON.parse(reportText(full)));
eq(back, full, 'a report survives the trip');

if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.log('all ok');
