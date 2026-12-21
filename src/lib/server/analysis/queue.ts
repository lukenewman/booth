/**
 * The background analysis queue: the audio files someone wants analysed get
 * Booth's analysis, newest first, the deck's track and files headed to a stick
 * before anything else. "Wanted" is on request (BOO-181, see requests.ts) unless
 * the whole library is switched on. The
 * database is the queue (pendingFiles), so it survives restarts. Workers are
 * separate processes (see worker.ts); the server stays the only writer. Workers
 * are stopped when nothing is left, which returns their ~5 GB each.
 */
import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANALYSIS_VERSION } from './analyzeFile';
import { ensureModel, gridsSupported as machineGridsSupported } from './model';
import { refreshComparisons } from '../grid/compareStore';
import { adoptAnalysis, analysisDir, noteWorkerDeath, sameAudioDonor, saveAnalysis, waveformPath } from './store';
import { ffmpegFound } from '../ffmpeg';

export interface PendingFile {
	fileId: string;
	path: string;
}

export interface QueueStatus {
	total: number;
	done: number;
	/** Workers running; one about to be replaced counts. */
	running: number;
	mode: 'normal' | 'fast';
	/** Workers fast mode would run right now (1 on battery unless allowed): the card's fast-mode estimate. */
	fastWorkers: number;
	/** The same, leaving the battery out: 1 means this Mac is too small to go faster. */
	maxWorkers: number;
	/** 'requested': what was asked for, sticks, the deck, and files already analysed. 'library': everything. */
	scope: AnalysisScope;
	onBattery: boolean;
	batteryOverride: boolean;
	gridsSupported: boolean;
	model: 'ready' | 'downloading' | 'unavailable';
	modelProgress?: { bytes: number; total: number };
	modelError?: string;
	/** Files analysed so far, across all runs. */
	analysed: number;
	/** Files a track uses that are on disk. */
	library: number;
	/** Files whose analysis failed and won't be tried again until they change. */
	failed: number;
	/** False when Booth can't find ffmpeg, which every analysis needs. */
	ffmpeg: boolean;
	/** Files are waiting, but workers kept dying while starting up: nothing runs until the next kick (BOO-320). */
	stalled: boolean;
}

export type AnalysisScope = 'requested' | 'library';

export interface WorkerHandle {
	send(job: { fileId: string; path: string; wavePath: string }): void;
	onLine(cb: (msg: any) => void): void;
	onExit(cb: (code: number) => void): void;
	kill(): void;
}
export type WorkerSpawner = (opts: { noGrid: boolean }) => WorkerHandle;

/** A file that killed this many workers is left alone until it changes. */
const MAX_WORKER_DEATHS = 2;
/** Tries at getting a worker started before giving up until the next kick. */
const MAX_FAILED_STARTS = 3;
/** How often workers are checked for having gone quiet. */
const CHECK_EVERY_MS = 60_000;
/**
 * Checks in a row a worker may stay silent (starting up, or on one file) before it's replaced.
 * A track takes seconds and the longest one analysed (30 minutes) about one minute, so ten is
 * plenty on a slow Mac. Counted in checks, not clock time, so a Mac that slept isn't a quiet worker.
 */
export const QUIET_CHECKS = 10;

interface Environment {
	cores: number;
	memGb: number;
	onBattery: boolean;
	gridsSupported: boolean;
	modelReady: boolean;
	ffmpeg: boolean;
}
const environment: Environment = {
	cores: availableParallelism(),
	memGb: totalmem() / 2 ** 30,
	onBattery: false,
	gridsSupported: machineGridsSupported(),
	modelReady: false,
	ffmpeg: ffmpegFound(),
};
let testing = false;

/** Tests set the machine's shape instead of measuring it. */
export function __setEnvironmentForTests(e: Partial<Environment>): void {
	testing = true;
	Object.assign(environment, e);
}

let priorityProvider: (db: Database) => string[] = () => [];

/** Milestone 2's sticks: the files their playlists need go first. */
export function setPriorityProvider(fn: (db: Database) => string[]): void {
	priorityProvider = fn;
}

interface Row {
	id: string;
	path: string;
	first_seen_at: string;
	version: number | null;
	status: string | null;
	file_size: number | null;
	file_mtime_ms: number | null;
	attempts: number | null;
	error: string | null;
	wanted: number;
}

/**
 * Audio files a track uses, on disk, that need (re-)analysis. Unless `everything`
 * (default: the whole-library setting), only files that are wanted: requested,
 * already analysed (kept current when they change), or in `priority`.
 */
export function pendingFiles(db: Database, opts: { priority?: string[]; everything?: boolean } = {}): PendingFile[] {
	const everything = opts.everything ?? scope === 'library';
	const first = new Set(opts.priority ?? []);
	const rows = db
		.prepare(
			`SELECT f.id, f.path, f.first_seen_at, a.version, a.status, a.file_size, a.file_mtime_ms, a.attempts, a.error,
			        (a.file_id IS NOT NULL OR EXISTS (SELECT 1 FROM analysis_request r WHERE r.file_id = f.id)) AS wanted
			   FROM audio_file f
			   LEFT JOIN file_analysis a ON a.file_id = f.id
			  WHERE f.present = 1
			    AND EXISTS (SELECT 1 FROM source_link sl WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id)
			  ORDER BY f.first_seen_at DESC, f.id`,
		)
		.all() as Row[];
	const out: PendingFile[] = [];
	for (const r of rows) {
		if (!everything && !r.wanted && !first.has(r.id)) continue; // Not stat'd: a big library stays cheap to scan.
		let st;
		try {
			st = statSync(r.path);
		} catch {
			continue; // Missing for now (an unplugged drive): not marked, picked up when it's back.
		}
		// Within a millisecond is the same time: Bun before 1.4 dropped the fraction that 1.4 reads (and this rounds), so the two store one file a millisecond apart.
		const changed = r.file_size !== st.size || r.file_mtime_ms == null || Math.abs(r.file_mtime_ms - st.mtimeMs) > 1;
		const pending =
			r.version == null ||
			changed ||
			r.version < ANALYSIS_VERSION ||
			(r.status === 'no_grid' && environment.gridsSupported && environment.modelReady) ||
			(r.status === 'failed' && (r.attempts ?? 0) > 0 && (r.attempts ?? 0) < MAX_WORKER_DEATHS) ||
			// Failed only because there was no ffmpeg (before Booth shipped its own, BOO-248).
			(r.status === 'failed' && environment.ffmpeg && !!r.error?.startsWith('ffmpeg not found'));
		if (pending) out.push({ fileId: r.id, path: r.path });
	}
	return [...out.filter((f) => first.has(f.fileId)), ...out.filter((f) => !first.has(f.fileId))];
}

function libraryCounts(db: Database): { analysed: number; library: number; failed: number } {
	const r = db
		.prepare(
			`SELECT COUNT(*) AS library, COUNT(a.file_id) - COUNT(CASE WHEN a.status = 'failed' THEN 1 END) AS analysed,
			        COUNT(CASE WHEN a.status = 'failed' THEN 1 END) AS failed
			   FROM audio_file f
			   LEFT JOIN file_analysis a ON a.file_id = f.id
			  WHERE f.present = 1
			    AND EXISTS (SELECT 1 FROM source_link sl WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id)`,
		)
		.get() as { library: number; analysed: number; failed: number };
	return r;
}

// ---- State ------------------------------------------------------------

let db: Database | null = null;
let spawn: WorkerSpawner = realSpawner;
let mode: 'normal' | 'fast' = process.env.BOOTH_ANALYSIS_MODE === 'fast' ? 'fast' : 'normal';
let batteryOverride = process.env.BOOTH_ANALYSIS_BATTERY_OVERRIDE === '1';
let scope: AnalysisScope = process.env.BOOTH_ANALYSIS_SCOPE === 'library' ? 'library' : 'requested';
let modelState: QueueStatus['model'] = 'unavailable';
let modelError: string | undefined;
let modelProgress: QueueStatus['modelProgress'];
let queue: PendingFile[] = [];
let total = 0;
let done = 0;
let batteryTimer: ReturnType<typeof setInterval> | null = null;
let checkTimer: ReturnType<typeof setInterval> | null = null;
/** Tries in a row where every worker died before it was ready. */
let failedStarts = 0;
let replaceTimer: ReturnType<typeof setTimeout> | null = null;
interface Worker {
	handle: WorkerHandle;
	job: (PendingFile & { size: number; mtimeMs: number }) | null;
	ready: boolean;
	exited: boolean;
	/** Checks since it last said anything or was given a file. */
	quiet: number;
}
const workers: Worker[] = [];

export function workerTarget(): number {
	return mode === 'normal' ? 1 : fastWorkerTarget();
}

function fastWorkerTarget(): number {
	return environment.onBattery && !batteryOverride ? 1 : maxWorkerTarget();
}

function maxWorkerTarget(): number {
	// Each worker holds 4.5–5 GB while it runs (measured 2026-11-25); leave 4 GB for everything else.
	const byMemory = Math.floor((environment.memGb - 4) / 5);
	return Math.max(1, Math.min(environment.cores - 2, byMemory));
}

export function analysisStatus(): QueueStatus {
	let counts = { analysed: 0, library: 0, failed: 0 };
	try {
		if (db) counts = libraryCounts(db);
	} catch {
		// No analysis table yet: report nothing analysed.
	}
	return {
		total,
		done,
		running: workers.length || (replaceTimer ? 1 : 0),
		mode,
		fastWorkers: fastWorkerTarget(),
		maxWorkers: maxWorkerTarget(),
		scope,
		onBattery: environment.onBattery,
		batteryOverride,
		gridsSupported: environment.gridsSupported,
		model: modelState,
		modelProgress,
		modelError,
		ffmpeg: environment.ffmpeg,
		stalled: failedStarts >= MAX_FAILED_STARTS && queue.length > 0,
		...counts,
	};
}

/** Whether background analysis is on at all (off under BOOTH_NO_ANALYSIS, or before it starts). */
export function analysisActive(): boolean {
	return db !== null;
}

export function setQueueMode(m: 'normal' | 'fast', override: boolean): void {
	mode = m;
	batteryOverride = override;
	failedStarts = 0; // Asked for by hand, and slower may be what it takes to start.
	fill();
}

export function analysisScope(): AnalysisScope {
	return scope;
}

/** Whole library or on request; switching re-reads what's pending. */
export function setAnalysisScope(s: AnalysisScope): void {
	scope = s;
	kickAnalysisQueue();
}

/** Starts the queue once; later calls just kick it. */
export function startAnalysisQueue(database: Database, spawner?: WorkerSpawner): void {
	if (spawner) spawn = spawner;
	if (db) return kickAnalysisQueue();
	db = database;
	mkdirSync(analysisDir(), { recursive: true }); // Workers write their waveforms here.
	if (testing) {
		modelState = environment.modelReady ? 'ready' : 'unavailable';
		kickAnalysisQueue();
		return;
	}
	// Started from the first request: get out of its context before spawning
	// anything (spawning inside SvelteKit's request store breaks that request).
	modelState = 'downloading';
	const timer = setTimeout(() => void beginInBackground(), 1000);
	(timer as unknown as { unref?: () => void }).unref?.();
}

async function beginInBackground(): Promise<void> {
	await checkBattery();
	batteryTimer = setInterval(() => void checkBattery(), 60_000);
	(batteryTimer as unknown as { unref?: () => void }).unref?.();
	checkTimer = setInterval(checkWorkers, CHECK_EVERY_MS);
	(checkTimer as unknown as { unref?: () => void }).unref?.();
	if (environment.gridsSupported) {
		ensureModel((bytes, t) => (modelProgress = { bytes, total: t }))
			.then(() => {
				modelState = 'ready';
				environment.modelReady = true;
				modelProgress = undefined;
				kickAnalysisQueue();
			})
			.catch((e) => {
				modelState = 'unavailable';
				modelError = (e as Error).message;
				console.warn('[analysis] going on without the beat model:', modelError);
				kickAnalysisQueue();
			});
		return; // Grid workers wait for the model; the catch path runs waveform-only.
	}
	modelState = 'unavailable';
	kickAnalysisQueue();
}

/** Re-reads what's pending (after a library sync, or a stick's playlists change). */
export function kickAnalysisQueue(): void {
	if (!db || modelState === 'downloading') return;
	failedStarts = 0;
	try {
		refill();
	} catch (e) {
		// Never take the server down over background work (a database without the
		// analysis table yet, say, when a long-running dev server hot-reloads this).
		console.warn('[analysis] queue paused:', (e as Error).message);
	}
}

function refill(): void {
	if (!db) return;
	const busy = new Set(workers.map((w) => w.job?.fileId).filter(Boolean));
	queue = adoptSameAudio(db, pendingFiles(db, { priority: priorityProvider(db) }).filter((f) => !busy.has(f.fileId)));
	// A new run starts counting from zero; one in progress keeps its count.
	if (busy.size === 0) done = 0;
	total = done + busy.size + queue.length;
	fill();
}

/**
 * Files whose exact audio another file already has analysed (a takeover's copies, a re-filed
 * duplicate) take that analysis instead of a decode; the rest are returned to be decoded.
 * The takeover's tag writes leave the coded audio alone, and redoing a copy gave byte-identical
 * waveforms and grids, so there is nothing to gain from the minutes of battery.
 */
export function adoptSameAudio(database: Database, pending: PendingFile[]): PendingFile[] {
	const rest: PendingFile[] = [];
	for (const f of pending) {
		try {
			const st = statSync(f.path);
			const file = { size: st.size, mtimeMs: Math.round(st.mtimeMs) };
			const donor = sameAudioDonor(database, f.fileId, file);
			if (!donor) { rest.push(f); continue; }
			adoptAnalysis(database, f.fileId, donor, file);
			try {
				refreshComparisons(database, { fileIds: [f.fileId] });
			} catch (e) {
				console.error('[analysis] grid comparison failed:', e);
			}
		} catch {
			rest.push(f); // Can't look or copy: decode it as usual.
		}
	}
	return rest;
}

export function stopAnalysisQueue(): void {
	for (const w of [...workers]) stopWorker(w);
	if (replaceTimer) clearTimeout(replaceTimer);
	replaceTimer = null;
	queue = [];
	if (batteryTimer) clearInterval(batteryTimer);
	batteryTimer = null;
	if (checkTimer) clearInterval(checkTimer);
	checkTimer = null;
	db = null;
}

function fill(): void {
	if (!db) return;
	const live = workers.filter((w) => !w.exited);
	// Too many (mode changed down): stop idle ones.
	for (const w of live.filter((w) => !w.job).slice(0, Math.max(0, live.length - workerTarget()))) stopWorker(w);
	const alive = workers.filter((w) => !w.exited).length;
	// After a failed start, one at a time: it's likely memory. After too many, none.
	const target = failedStarts === 0 ? workerTarget() : failedStarts < MAX_FAILED_STARTS ? 1 : 0;
	const wanted = Math.min(target, queue.length + workers.filter((w) => w.job).length);
	for (let i = alive; i < wanted; i++) startWorker();
	for (const w of workers) if (w.ready && !w.job && !w.exited) dispatch(w);
}

function startWorker(): void {
	const noGrid = !environment.gridsSupported || modelState !== 'ready';
	const handle = spawn({ noGrid });
	const w: Worker = { handle, job: null, ready: false, exited: false, quiet: 0 };
	workers.push(w);
	handle.onLine((msg) => {
		if (w.exited) return;
		w.quiet = 0;
		if (msg.ready) {
			w.ready = true;
			failedStarts = 0;
			dispatch(w);
			return;
		}
		const job = w.job;
		if (!job || msg.fileId !== job.fileId || !db) {
			console.warn(`[analysis] ignored a result for ${msg.fileId}; the worker was on ${job?.fileId ?? 'nothing'}`);
			return;
		}
		w.job = null;
		try {
			saveResult(db, job, msg);
		} catch (e) {
			// Booth's trouble, not the file's (it may have just left the library): not marked failed,
			// so the next kick tries it again. The worker goes on to the next file (BOO-352).
			console.error(`[analysis] could not save the result for ${job.fileId}:`, e);
		}
		done++;
		dispatch(w);
	});
	handle.onExit((code) => {
		if (w.exited) return; // Stopped on purpose.
		console.warn(`[analysis] a worker died (code ${code}) ${w.job ? `on ${w.job.fileId}` : w.ready ? 'between files' : 'starting up'}`);
		w.exited = true;
		workers.splice(workers.indexOf(w), 1);
		lostWorker(w);
	});
}

function saveResult(database: Database, job: NonNullable<Worker['job']>, msg: any): void {
	if (!msg.ok) {
		console.warn(`[analysis] ${job.fileId} failed: ${msg.error}`);
		return saveAnalysis(database, job.fileId, job, { failed: String(msg.error) });
	}
	saveAnalysis(database, job.fileId, job, { ...msg.analysis, waveforms: null as never }, waveformPath(job.fileId) + '.tmp', msg.tookMs);
	try {
		refreshComparisons(database, { fileIds: [job.fileId] });
	} catch (e) {
		console.error('[analysis] grid comparison failed:', e);
	}
}

/** A worker died, or was stopped for going quiet: count it against its file, if it had one, and replace it. */
function lostWorker(w: Worker): void {
	if (!db) return;
	if (w.job) {
		try {
			noteWorkerDeath(db, w.job.fileId, w.job);
		} catch (e) {
			console.error(`[analysis] could not record a worker lost on ${w.job.fileId}:`, e);
		}
		done++;
		w.job = null;
	} else if (!w.ready) {
		// Died starting up, which is no file's fault. Any others alive carry on without it.
		if (workers.length) return;
		failedStarts++;
		if (failedStarts >= MAX_FAILED_STARTS) {
			console.warn(`[analysis] stopped: workers died starting up, ${failedStarts} tries in a row`);
			return;
		}
	}
	replaceSoon();
}

/** Replaces workers that have gone quiet, and gives waiting files to idle ones, so no stall lasts until a restart (BOO-352). */
export function checkWorkers(): void {
	if (!db) return;
	for (const w of [...workers]) {
		if (w.ready && !w.job) continue; // Idle: fill() below gives it a file, or it's stopped.
		if (++w.quiet < QUIET_CHECKS) continue;
		console.warn(`[analysis] replacing a worker that went quiet ${w.job ? `on ${w.job.fileId}` : 'starting up'}`);
		stopWorker(w);
		lostWorker(w);
	}
	fill();
}

/** Starts a replacement in a moment, if work remains. */
function replaceSoon(): void {
	replaceTimer ??= setTimeout(() => {
		replaceTimer = null;
		fill();
	}, testing ? 0 : 1000);
}

function stopWorker(w: Worker): void {
	w.exited = true;
	workers.splice(workers.indexOf(w), 1);
	w.handle.kill();
}

function dispatch(w: Worker): void {
	if (w.exited || w.job || !w.ready) return;
	while (queue.length) {
		const next = queue.shift()!;
		let st;
		try {
			st = statSync(next.path);
		} catch {
			total--;
			continue; // Gone since it was queued; picked up again when it's back.
		}
		w.job = { ...next, size: st.size, mtimeMs: Math.round(st.mtimeMs) };
		w.quiet = 0;
		w.handle.send({ fileId: next.fileId, path: next.path, wavePath: waveformPath(next.fileId) });
		return;
	}
	// Nothing left for this one: stop it to give its memory back.
	stopWorker(w);
}

async function checkBattery(): Promise<void> {
	if (process.platform !== 'darwin') return;
	try {
		// Not spawnSync: see listVolumes (stick/volumes.ts).
		const out = await new Response(Bun.spawn(['pmset', '-g', 'batt'], { stdout: 'pipe', stderr: 'ignore' }).stdout).text();
		const was = environment.onBattery;
		environment.onBattery = out.includes("'Battery Power'");
		if (was !== environment.onBattery) fill();
	} catch {
		// No pmset: treat as mains.
	}
}

/** The worker script: the built bundle in production, the source under `bun dev`. */
function workerFile(): string {
	if (process.env.BOOTH_ANALYSIS_WORKER) return process.env.BOOTH_ANALYSIS_WORKER;
	const here = fileURLToPath(import.meta.url);
	if (here.endsWith('.ts')) return join(dirname(here), 'worker.ts');
	// Built: this module sits somewhere under build/server; the worker is build/analysis-worker.js.
	for (let d = dirname(here), k = 0; k < 6; d = dirname(d), k++) {
		const candidate = join(d, 'analysis-worker.js');
		if (existsSync(candidate)) return candidate;
	}
	return join(process.cwd(), 'build', 'analysis-worker.js');
}

const liveProcs = new Set<ReturnType<typeof Bun.spawn>>();
let exitHooked = false;
function hookExit(): void {
	if (exitHooked) return;
	exitHooked = true;
	const killAll = () => {
		for (const p of liveProcs) p.kill();
	};
	process.once('exit', killAll);
	for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => { killAll(); });
}

/** What a worker prints when something is wrong: often the only trace of why one died. */
async function logStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
	const decoder = new TextDecoder();
	let buf = '';
	try {
		for await (const chunk of stream) {
			const lines = (buf + decoder.decode(chunk, { stream: true })).split('\n');
			buf = lines.pop()!.slice(-4096);
			for (const line of lines) if (line.trim()) console.warn('[analysis] worker:', line);
		}
	} catch {
		// Gone with its worker.
	}
	if (buf.trim()) console.warn('[analysis] worker:', buf);
}

function realSpawner({ noGrid }: { noGrid: boolean }): WorkerHandle {
	hookExit();
	const proc = Bun.spawn(['nice', '-n', '10', process.execPath, workerFile()], {
		stdin: 'pipe',
		stdout: 'pipe',
		stderr: 'pipe', // Into the log (BOO-353).
		env: { ...process.env, ...(noGrid ? { BOOTH_ANALYSIS_NO_GRID: '1' } : {}) },
	});
	// A worker must never keep the server alive: adapter-node's graceful shutdown
	// waits for the event loop to drain, and a busy worker would hold it open.
	proc.unref();
	liveProcs.add(proc);
	void proc.exited.then(() => liveProcs.delete(proc));
	let onLine: (msg: any) => void = () => {};
	let onExit: (code: number) => void = () => {};
	void (async () => {
		const decoder = new TextDecoder();
		let buf = '';
		for await (const chunk of proc.stdout) {
			buf += decoder.decode(chunk, { stream: true });
			let nl;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				let msg;
				try {
					msg = JSON.parse(line);
				} catch {
					continue; // Not ours (a library printing to stdout): ignore.
				}
				try {
					onLine(msg);
				} catch (e) {
					console.error('[analysis] handling a worker message failed:', e);
				}
			}
		}
	})().catch((e) => console.error('[analysis] reading from a worker failed:', e));
	void logStderr(proc.stderr);
	void proc.exited.then((code) => onExit(code));
	return {
		send: (job) => {
			proc.stdin.write(JSON.stringify(job) + '\n');
			proc.stdin.flush();
		},
		onLine: (cb) => (onLine = cb),
		onExit: (cb) => (onExit = cb),
		kill: () => proc.kill(),
	};
}
