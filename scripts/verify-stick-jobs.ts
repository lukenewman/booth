// Sync jobs: one per stick, analysis first, the result recorded; an unplugged
// stick ends the job cleanly; cancelling aborts the sync.
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { createStick, getStick } from '../src/lib/server/stick/sticks';
import { cancelSync, chooseFor, jobFor, startSync, unanalysed } from '../src/lib/server/stick/jobs';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const settle = async (until: () => boolean, ms = 3000) => {
	const t = Date.now();
	while (!until() && Date.now() - t < ms) await Bun.sleep(10);
};
const db = new Database(':memory:');
runMigrations(db);
const root = mkdtempSync(join(tmpdir(), 'booth-jobs-'));
createStick(db, 'One', 's1');

/** The history of every sync (BOO-243). */
const syncs = () => db.prepare(`SELECT outcome, took_ms, tracks, finished_at FROM stick_sync ORDER BY rowid`).all() as { outcome: string | null; took_ms: number; tracks: number | null; finished_at: string | null }[];

let releaseSync: () => void = () => {};
const states: string[] = [];
const fakeSync = (async (_db: unknown, _root: string, _sel: unknown, opts: { onProgress?: (p: unknown) => void; signal?: AbortSignal }) => {
	opts.onProgress?.({ phase: 'copying', done: 0, total: 1 });
	await new Promise<void>((r) => { releaseSync = r; opts.signal?.addEventListener('abort', () => r()); });
	if (opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: 0 } };
	return { ok: true, stickId: 's1', copied: 1, reanalysed: 0, removed: 0, kept: 0, conversions: 0, skipped: [], failed: [], playlistKeys: { p: 'k' } };
}) as never;
let waited: string[] | null = null;
const job = startSync(db, 's1', root, { sync: fakeSync, files: () => ['f1', 'f2'], waitForAnalysis: async (ids) => { waited = ids; states.push('analysing'); } });
assert(job.state === 'analysing', 'starts by getting tracks analysed');
await settle(() => jobFor('s1')?.state === 'syncing');
assert(JSON.stringify(waited) === '["f1","f2"]', 'waited for the unanalysed files');
assert(jobFor('s1')?.state === 'syncing', 'then syncs');
assert(startSync(db, 's1', root, { sync: fakeSync }) === jobFor('s1'), 'a second start returns the running job');
releaseSync();
await settle(() => jobFor('s1')?.state === 'done');
assert(jobFor('s1')?.state === 'done' && getStick(db, 's1')?.lastSyncedAt !== null, 'done, and the sync recorded');
assert(syncs()[0].outcome === 'done' && syncs()[0].tracks === 1 && syncs()[0].finished_at !== null, 'a finished sync is recorded');

// Unplugged mid-sync.
const gone = join(root, 'gone');
mkdirSync(gone);
startSync(db, 's1', gone, { files: () => [], sync: (async () => { rmSync(gone, { recursive: true }); throw new Error('ENOENT: no such file'); }) as never });
await settle(() => jobFor('s1')?.state === 'problem');
const j = jobFor('s1');
assert(j?.state === 'problem' && j.problem.kind === 'unplugged', 'an unplugged stick ends the job as unplugged');
assert(syncs()[1].outcome === 'unplugged' && syncs()[1].tracks === null, 'a failed one keeps its kind, not its message');

// Cancelled.
startSync(db, 's1', root, { files: () => [], sync: fakeSync });
await settle(() => jobFor('s1')?.state === 'syncing');
cancelSync('s1');
await settle(() => jobFor('s1')?.state === 'problem');
const c = jobFor('s1');
assert(c?.state === 'problem' && c.problem.kind === 'cancelled', 'cancel aborts the sync');
assert(syncs()[2].outcome === 'cancelled', 'a stopped one says so');

// Stopped while still waiting for analysis: the sync never began.
startSync(db, 's1', root, { sync: fakeSync, files: () => ['f1'], waitForAnalysis: async () => cancelSync('s1') });
await settle(() => jobFor('s1')?.state === 'problem');
assert(syncs().length === 3, 'one stopped before the sync began is not recorded');

// The choose screen: the job waits for the stick page's picks.
type ChooseOpts = { choose?: (rows: unknown[]) => Promise<Record<string, string> | null>; signal?: AbortSignal };
let answered: Record<string, string> | null | undefined;
const choosingSync = (async (_db: unknown, _root: string, _sel: unknown, opts: ChooseOpts) => {
	answered = await opts.choose!([{ fileId: 'f1', trackId: 't1', label: 'A — x', reason: 'both', booth: null, player: { cues: [], grid: null } }]);
	if (!answered || opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: 0 } };
	return { ok: true, stickId: 's1', copied: 0, reanalysed: 0, removed: 0, kept: 0, conversions: 0, skipped: [], failed: [], playlistKeys: {} };
}) as never;
assert(chooseFor('nope', { f1: 'player' }) === 'not-choosing', 'chooseFor with no job → not-choosing');
assert(chooseFor('s1', { f1: 'player' }) === 'not-choosing', 'chooseFor with a job not choosing → not-choosing');
answered = undefined;
startSync(db, 's1', root, { files: () => [], sync: choosingSync });
await settle(() => jobFor('s1')?.state === 'choosing');
const ch = jobFor('s1');
assert(ch?.state === 'choosing' && ch.rows.length === 1 && ch.rows[0].fileId === 'f1', 'the job reaches choosing, with the row');
assert(chooseFor('s1', {}) === 'incomplete' && jobFor('s1')?.state === 'choosing', 'a pick missing → incomplete, still choosing');
assert(chooseFor('s1', { f1: 'both' } as never) === 'incomplete', 'a pick that is neither → incomplete');
await Bun.sleep(300);
assert(chooseFor('s1', { f1: 'player' }) === 'ok', 'all picked → ok');
await settle(() => jobFor('s1')?.state === 'done');
assert(syncs().at(-1)!.took_ms < 200, 'waiting for picks is not counted');
assert(JSON.stringify(answered) === '{"f1":"player"}' && jobFor('s1')?.state === 'done', 'the sync got the picks and the job is done');
// stop at the screen
answered = undefined;
startSync(db, 's1', root, { files: () => [], sync: choosingSync });
await settle(() => jobFor('s1')?.state === 'choosing');
cancelSync('s1');
await settle(() => jobFor('s1')?.state === 'problem');
const st = jobFor('s1');
assert(answered === null && st?.state === 'problem' && st.problem.kind === 'cancelled', 'Stop at the screen: choose answers null, cancelled');
// unplugged at the screen (Review Focus 1)
const gone2 = join(root, 'gone2');
mkdirSync(gone2);
answered = undefined;
startSync(db, 's1', gone2, { files: () => [], sync: choosingSync });
await settle(() => jobFor('s1')?.state === 'choosing');
rmSync(gone2, { recursive: true });
const t0 = Date.now();
await settle(() => jobFor('s1')?.state === 'problem', 3000);
const un = jobFor('s1');
assert(answered === null && un?.state === 'problem' && un.problem.kind === 'unplugged' && Date.now() - t0 < 2500, `unplugged at the screen → unplugged within ~2 s (${Date.now() - t0} ms)`);

// Old playlist folders: only with the box ticked, and only until the first sync completes (BOO-269).
{
	const { createPlaylist } = await import('../src/lib/server/library/playlists');
	const { recordSync, setClearFolders, setFound, setSelection } = await import('../src/lib/server/stick/sticks');
	const p = createPlaylist(db, 'House');
	createStick(db, 'Used', 's2');
	setSelection(db, 's2', { folderIds: [], playlistIds: [p.id] });
	setFound(db, 's2', { folders: [{ path: 'House', name: 'House', parent: null, playlistId: p.id }, { path: 'Mystery', name: 'Mystery', parent: null, playlistId: null }], rekordbox: null, playlistIds: [p.id] });
	let passed: unknown;
	let full = false;
	const spy = (async (_db: unknown, _root: string, _sel: unknown, opts: { oldFolders?: unknown }) => {
		passed = opts.oldFolders;
		return full ? { ok: false, problem: { kind: 'no-space', needed: 2, free: 1 } } : { ok: false, problem: { kind: 'not-writable' } };
	}) as never;
	const run = async () => {
		passed = undefined;
		startSync(db, 's2', root, { files: () => [], sync: spy });
		await settle(() => jobFor('s2')?.state === 'problem');
		const j = jobFor('s2');
		return j?.state === 'problem' && j.problem.kind === 'no-space' ? !!j.problem.canClearFolders : null;
	};
	const none = () => !passed || (passed as unknown[]).length === 0;
	await run();
	assert(none(), 'box off: no old folders are touched');
	full = true;
	assert((await run()) === true, 'out of space with the box off: clearing the folders is offered');
	setSelection(db, 's2', { folderIds: [], playlistIds: [] });
	assert((await run()) === false, 'but not for a playlist no longer ticked');
	setSelection(db, 's2', { folderIds: [], playlistIds: [p.id] });
	setClearFolders(db, 's2', true);
	assert((await run()) === false && JSON.stringify(passed) === JSON.stringify([{ path: 'House', playlistId: p.id }]), `box on: the matched folders go to the sync, unmatched ones don't (${JSON.stringify(passed)})`);
	recordSync(db, 's2', { ok: true, stickId: 's2', copied: 0, playlistKeys: {} } as never);
	assert((await run()) === false && none(), 'after a completed sync, never again');
	setClearFolders(db, 's2', false);
	assert((await run()) === false, 'nor offered');
}

db.prepare(`INSERT INTO audio_file (id, path) VALUES ('a', '/a'), ('b', '/b'), ('c', '/c')`).run();
db.prepare(`INSERT INTO file_analysis (file_id, version, status) VALUES ('a', 1, 'ok'), ('b', 1, 'failed')`).run();
assert(JSON.stringify(unanalysed(db, ['a', 'b', 'c'])) === '["c"]', 'unanalysed: no row yet (a decode failure is final)');

// A history write that fails never fails the sync.
db.exec('DROP TABLE stick_sync');
const warn = console.warn;
let warned = 0;
console.warn = () => warned++;
startSync(db, 's1', root, { files: () => [], sync: fakeSync });
await settle(() => jobFor('s1')?.state === 'syncing');
releaseSync();
await settle(() => jobFor('s1')?.state === 'done');
console.warn = warn;
assert(jobFor('s1')?.state === 'done' && warned > 0, 'no history table: the sync still finishes, with a warning');
if (failures) process.exit(1);
