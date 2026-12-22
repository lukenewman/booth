/** The log with the real files, jobs and clock (BOO-353). */
import { dev } from '$app/environment';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { analysisActive, analysisStatus } from '../analysis/queue';
import { isBackupRunning } from '../backup/runner';
import { getDb } from '../db';
import { env } from '../env';
import { importStateNow } from '../library/rekordboxJob';
import { syncInFlight } from '../library/sync_run';
import { boothVersion, chip, macosVersion } from '../machine';
import { listSources } from '../sources/registry';
import { runningSyncs } from '../stick/jobs';
import { isTakeoverRunning } from '../takeover/runner';
import { installLog, runningLog } from './install';
import { createWatch, type JobView } from './watch';

/** Once the settings are loaded, before anything else starts. */
export function startLog(): void {
	installLog({
		path: join(dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db')), 'logs', dev ? 'booth-dev.log' : 'booth.log'),
		app: dev ? process.cwd() : dirname(dirname(resolve(process.argv[1] ?? '.'))),
		says: dev ? 'the dev server' : 'the server on its own',
		noteCrashes: !dev,
	});
	console.log(`[app] booth ${boothVersion()}, macOS ${macosVersion()}, ${chip()}${globalThis.__boothDesktop ? ', desktop app' : ''}`);
}

function analysis(): JobView | null {
	if (!analysisActive()) return null;
	const s = analysisStatus();
	if (s.model === 'downloading') {
		const p = s.modelProgress;
		return { says: `downloading the beat model${p?.total ? `, ${Math.floor((p.bytes / p.total) * 100)}%` : ''}`, mark: `model ${p?.bytes ?? 0}` };
	}
	if (s.done >= s.total) return null;
	return { says: `${s.done} of ${s.total} files done, ${s.running} working${s.mode === 'fast' ? ', fast' : ''}${s.onBattery ? ', on battery' : ''}${s.stalled ? ', workers won’t start' : ''}`, mark: `${s.done} ${s.total}` };
}

interface Run { id: string; done: number; total: number; bytes: number }
const latestRun = (sql: string) => getDb().prepare(sql).get() as Run | null;

function takeover(): JobView | null {
	if (!isTakeoverRunning()) return null;
	const r = latestRun(`SELECT id, releases_done AS done, releases_total AS total, bytes_done AS bytes FROM takeover_run WHERE state = 'running' ORDER BY started_at DESC LIMIT 1`);
	return { says: r ? `${r.done} of ${r.total} releases done` : 'starting', mark: r ? `${r.id} ${r.done} ${r.bytes}` : '' };
}

function backup(): JobView | null {
	if (!isBackupRunning()) return null;
	const r = latestRun(`SELECT id, files_done AS done, files_total AS total, bytes_done AS bytes FROM backup_run WHERE state = 'running' ORDER BY started_at DESC LIMIT 1`);
	return { says: r ? `${r.done} of ${r.total} files done` : 'running (it doesn’t say how far)', mark: r ? `${r.id} ${r.done} ${r.bytes}` : '' };
}

function sticks(): JobView | null {
	const running = runningSyncs();
	if (!running.length) return null;
	const says = running.map((s) => (s.state === 'analysing' ? `waiting for ${s.waiting} files to be analysed` : s.state === 'syncing' ? `${s.progress.phase} ${s.progress.done} of ${s.progress.total}` : 'waiting for choices'));
	return {
		says: says.join('; '),
		mark: JSON.stringify(running.map((s) => (s.state === 'analysing' ? s.waiting : s.state === 'syncing' ? [s.progress.phase, s.progress.done, s.progress.bytesDone] : 0))),
		waitsForPerson: running.every((s) => s.state === 'choosing'),
	};
}

function rekordbox(): JobView | null {
	const s = importStateNow(getDb());
	return s.phase === 'tracks' || s.phase === 'cues' || s.phase === 'playlists' ? { says: `importing ${s.phase}`, mark: s.phase } : null;
}

const sync = (id: string) => (): JobView | null => (syncInFlight(id) ? { says: 'running (it doesn’t say how far)', mark: '' } : null);

const jobs = (): Record<string, () => JobView | null> => ({
	analysis,
	'managing files': takeover,
	backup,
	'stick sync': sticks,
	'rekordbox import': rekordbox,
	...Object.fromEntries(listSources().filter((s) => !s.isStub).map((s) => [`${s.id} sync`, sync(s.id)])),
});

/** The jobs under way, for feedback. */
export function jobsNow(): { name: string; says: string }[] {
	return Object.entries(jobs()).flatMap(([name, look]) => {
		try {
			const job = look();
			return job ? [{ name, says: job.says }] : [];
		} catch {
			return [{ name, says: 'can’t tell how it’s doing' }];
		}
	});
}

// On globalThis: a dev reload re-runs this module, and must replace the timer, not add one.
const g = globalThis as typeof globalThis & { __boothLogTimer?: ReturnType<typeof setInterval> };
let watching = false;

/** Looks at the background jobs once a minute. */
export function watchJobsOnce(): void {
	if (watching) return;
	watching = true;
	clearInterval(g.__boothLogTimer);
	const watch = createWatch({
		jobs: jobs(),
		log: (level, line) => console[level](`[jobs] ${line}`),
	});
	g.__boothLogTimer = setInterval(() => {
		watch.tick();
		runningLog()?.flush();
	}, 60_000);
	(g.__boothLogTimer as unknown as { unref?: () => void }).unref?.();
}
