// Sync jobs: one per stick, analysis first, the result recorded; an unplugged
// stick ends the job cleanly; cancelling aborts the sync.
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { createStick, getStick } from '../src/lib/server/stick/sticks';
import { cancelSync, jobFor, startSync, unanalysed } from '../src/lib/server/stick/jobs';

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

// Unplugged mid-sync.
const gone = join(root, 'gone');
mkdirSync(gone);
startSync(db, 's1', gone, { files: () => [], sync: (async () => { rmSync(gone, { recursive: true }); throw new Error('ENOENT: no such file'); }) as never });
await settle(() => jobFor('s1')?.state === 'problem');
const j = jobFor('s1');
assert(j?.state === 'problem' && j.problem.kind === 'unplugged', 'an unplugged stick ends the job as unplugged');

// Cancelled.
startSync(db, 's1', root, { files: () => [], sync: fakeSync });
await settle(() => jobFor('s1')?.state === 'syncing');
cancelSync('s1');
await settle(() => jobFor('s1')?.state === 'problem');
const c = jobFor('s1');
assert(c?.state === 'problem' && c.problem.kind === 'cancelled', 'cancel aborts the sync');

db.prepare(`INSERT INTO audio_file (id, path) VALUES ('a', '/a'), ('b', '/b'), ('c', '/c')`).run();
db.prepare(`INSERT INTO file_analysis (file_id, version, status) VALUES ('a', 1, 'ok'), ('b', 1, 'failed')`).run();
assert(JSON.stringify(unanalysed(db, ['a', 'b', 'c'])) === '["c"]', 'unanalysed: no row yet (a decode failure is final)');
if (failures) process.exit(1);
