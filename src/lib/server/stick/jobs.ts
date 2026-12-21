/**
 * One background sync per stick. The job first gets the stick's unanalysed
 * tracks analysed (the queue already does stick files first; the job waits for
 * them), then syncs, then records the result. The screen polls the job's state.
 */
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { analysisStatus, kickAnalysisQueue } from '../analysis/queue';
import { desiredState } from './desired';
import { syncStick, type ChoicePick, type ChoiceRow, type SyncProblem, type SyncProgress, type SyncResult } from './engine';
import { finishStickSync, getStick, recordSync, startStickSync, type Stick } from './sticks';
import { writeTracksSoon } from '../library/ownedWritesLive';

export type JobProblem = SyncProblem | { kind: 'unplugged' } | { kind: 'error'; message: string };
export type JobState =
	| { state: 'analysing'; waiting: number }
	| { state: 'syncing'; progress: SyncProgress }
	/** Paused before anything is saved: tracks changed on the player and in Booth wait for the stick page's picks. */
	| { state: 'choosing'; rows: ChoiceRow[] }
	| { state: 'done'; result: Omit<SyncResult, 'playlistKeys'>; at: string }
	| { state: 'problem'; problem: JobProblem; at: string };

interface Job {
	state: JobState;
	abort: AbortController;
	running: boolean;
	/** While choosing: hands the picks (or null, to stop) to the waiting sync. */
	answer?: (picks: Record<string, ChoicePick> | null) => void;
}
const jobs = new Map<string, Job>();

/** Files with no analysis yet. A decode failure is final; a worker that died once gets another go. */
export function unanalysed(db: Database, fileIds: string[]): string[] {
	if (!fileIds.length) return [];
	const done = new Set(
		(db.prepare(`SELECT file_id FROM file_analysis WHERE file_id IN (${fileIds.map(() => '?').join(',')}) AND NOT (status = 'failed' AND attempts = 1)`).all(...fileIds) as { file_id: string }[]).map((r) => r.file_id),
	);
	return fileIds.filter((f) => !done.has(f));
}

/** Waits until the files are analysed, or the queue has stopped working on anything (analysis off, model missing). */
async function waitForQueue(db: Database, fileIds: string[], onWaiting: (n: number) => void, signal: AbortSignal): Promise<void> {
	kickAnalysisQueue();
	let idle = 0;
	const started = Date.now();
	while (!signal.aborted && Date.now() - started < 60 * 60_000) {
		const left = unanalysed(db, fileIds);
		onWaiting(left.length);
		if (!left.length) return;
		idle = analysisStatus().running === 0 ? idle + 1 : 0;
		if (idle >= 3) return;
		await Bun.sleep(2000);
	}
}

/** Keeps the history of syncs without ever failing one. */
function history<T>(write: () => T): T | null {
	try {
		return write();
	} catch (e) {
		console.warn('[stick] sync history not saved:', (e as Error).message);
		return null;
	}
}

/** The old playlist folders a stick held when it was set up that match a playlist, until its first sync completes. */
function matchedFolders(stick: Stick): { path: string; playlistId: string }[] {
	if (stick.lastSyncedAt) return [];
	return (stick.found?.folders ?? []).flatMap((f) => (f.playlistId ? [{ path: f.path, playlistId: f.playlistId }] : []));
}

/** Every sync under way, paused ones included. */
export function runningSyncs(): Exclude<JobState, { state: 'done' | 'problem' }>[] {
	return [...jobs.values()].filter((j) => j.running).flatMap(({ state: s }) => (s.state === 'done' || s.state === 'problem' ? [] : [s]));
}

export function jobFor(stickId: string): JobState | null {
	return jobs.get(stickId)?.state ?? null;
}

/** The stick page's picks for a job that's choosing: one per row, each 'booth' or 'player'. */
export function chooseFor(stickId: string, picks: Record<string, ChoicePick>): 'ok' | 'not-choosing' | 'incomplete' {
	const job = jobs.get(stickId);
	if (!job || job.state.state !== 'choosing' || !job.answer) return 'not-choosing';
	const answer: Record<string, ChoicePick> = {};
	for (const r of job.state.rows) {
		const p = picks?.[r.fileId];
		if (p !== 'booth' && p !== 'player') return 'incomplete';
		answer[r.fileId] = p;
	}
	job.answer(answer);
	return 'ok';
}

export function cancelSync(stickId: string): void {
	jobs.get(stickId)?.abort.abort();
}

export function startSync(
	db: Database,
	stickId: string,
	root: string,
	opts: {
		confirmTakeover?: boolean;
		clearRekordbox?: boolean;
		sync?: typeof syncStick;
		files?: () => string[];
		waitForAnalysis?: (fileIds: string[], onWaiting: (n: number) => void, signal: AbortSignal) => Promise<void>;
	} = {},
): JobState {
	const running = jobs.get(stickId);
	if (running?.running) return running.state;
	const stick = getStick(db, stickId);
	const job: Job = { state: { state: 'analysing', waiting: 0 }, abort: new AbortController(), running: true };
	jobs.set(stickId, job);
	let syncRow: string | null = null;
	let syncStarted = 0;
	/** Time spent on the choose screen, which isn't the sync's. */
	let pickingMs = 0;
	const finish = (state: JobState) => {
		const rowId = syncRow;
		if (rowId && (state.state === 'done' || state.state === 'problem')) {
			history(() =>
				finishStickSync(db, rowId, {
					outcome: state.state === 'done' ? 'done' : state.problem.kind,
					tookMs: performance.now() - syncStarted - pickingMs,
					tracks: state.state === 'done' ? state.result.copied : null,
				}),
			);
		}
		job.state = state;
		console[state.state === 'problem' ? 'warn' : 'log'](`[stick] sync ${state.state}`, state.state === 'done' ? { copied: state.result.copied } : state.state === 'problem' ? state.problem : '');
		job.running = false;
	};
	void (async () => {
		try {
			if (!stick) throw new Error('unknown stick');
			const files = opts.files ? opts.files() : [...desiredState(db, stick.selection).tracks.keys()];
			const missing = unanalysed(db, files);
			if (missing.length) {
				job.state = { state: 'analysing', waiting: missing.length };
				await (opts.waitForAnalysis ?? ((ids, onWaiting, signal) => waitForQueue(db, ids, onWaiting, signal)))(
					missing,
					(n) => (job.state = { state: 'analysing', waiting: n }),
					job.abort.signal,
				);
			}
			if (job.abort.signal.aborted) return finish({ state: 'problem', problem: { kind: 'cancelled', copied: 0 }, at: new Date().toISOString() });
			job.state = { state: 'syncing', progress: { phase: 'checking', done: 0, total: 0 } };
			syncStarted = performance.now();
			syncRow = history(() => startStickSync(db, stickId));
			const result = await (opts.sync ?? syncStick)(db, root, stick.selection, {
				confirmTakeover: opts.confirmTakeover,
				clearRekordbox: opts.clearRekordbox,
				oldFolders: stick.clearFolders ? matchedFolders(stick) : undefined,
				signal: job.abort.signal,
				onProgress: (progress) => (job.state = { state: 'syncing', progress }),
				onEdited: (ids) => writeTracksSoon(db, ids),
				// Wait for the stick page's picks; Stop, or the stick going away, answers null.
				choose: (rows) =>
					new Promise((resolve) => {
						const signal = job.abort.signal;
						const asked = performance.now();
						const done = (picks: Record<string, ChoicePick> | null) => {
							clearInterval(unplugged);
							pickingMs += performance.now() - asked;
							signal.removeEventListener('abort', stop);
							job.answer = undefined;
							job.state = { state: 'syncing', progress: { phase: 'checking', done: 0, total: 0 } };
							resolve(picks);
						};
						const stop = () => done(null);
						const unplugged = setInterval(() => !existsSync(root) && done(null), 1000);
						signal.addEventListener('abort', stop);
						job.answer = done;
						job.state = { state: 'choosing', rows };
						if (signal.aborted) done(null);
					}),
			});
			if (!result.ok) {
				let problem: JobProblem = existsSync(root) ? result.problem : { kind: 'unplugged' };
				if (problem.kind === 'no-space' && !stick.clearFolders) {
					const ticked = desiredState(db, stick.selection).playlistKeys;
					if (matchedFolders(stick).some((f) => f.playlistId in ticked)) problem = { ...problem, canClearFolders: true };
				}
				return finish({ state: 'problem', problem, at: new Date().toISOString() });
			}
			recordSync(db, stickId, result);
			const { playlistKeys: _, ...summary } = result;
			finish({ state: 'done', result: summary, at: new Date().toISOString() });
		} catch (e) {
			finish({
				state: 'problem',
				problem: existsSync(root) ? { kind: 'error', message: (e as Error).message } : { kind: 'unplugged' },
				at: new Date().toISOString(),
			});
		}
	})();
	return job.state;
}
