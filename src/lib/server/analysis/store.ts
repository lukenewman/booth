/**
 * Booth's per-file analysis in the database (file_analysis), with waveforms as
 * files beside it. The server is the only writer; workers hand over a temp
 * waveform file, renamed into place in the same call that writes its row, so a
 * crash never leaves a waveform without its row trusted as current.
 */
import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { noteQuietChanges } from '../db/quietWrites';
import type { StoredGrid } from './grid';
import { decodeWaveforms, type Waveforms } from './waveform';
import { ANALYSIS_VERSION, type FileAnalysis } from './analyzeFile';

/** Reads process.env, not $lib/server/env: scripts and the worker run outside SvelteKit. */
export function analysisDir(): string {
	return process.env.BOOTH_ANALYSIS_PATH || join(homedir(), '.booth/analysis');
}

export function waveformPath(fileId: string): string {
	return join(analysisDir(), `${fileId}.wave`);
}

export type AnalysisStatus = 'ok' | 'no_pulse' | 'no_grid' | 'failed';

export interface StoredAnalysis {
	fileId: string;
	version: number;
	status: AnalysisStatus;
	fileSize: number | null;
	fileMtimeMs: number | null;
	durationMs: number | null;
	bpm: number | null;
	grid: StoredGrid | null;
	error: string | null;
	attempts: number;
	waveforms: Waveforms | null;
}

export function saveAnalysis(
	db: Database,
	fileId: string,
	file: { size: number; mtimeMs: number },
	result: FileAnalysis | { failed: string },
	tmpWave?: string,
): void {
	let hasWaveform = 0;
	if (!('failed' in result) && tmpWave && existsSync(tmpWave)) {
		mkdirSync(dirname(waveformPath(fileId)), { recursive: true });
		renameSync(tmpWave, waveformPath(fileId));
		hasWaveform = 1;
	} else if (!('failed' in result)) {
		rmSync(waveformPath(fileId), { force: true });
	}
	const a = 'failed' in result ? null : result;
	const r = db
		.prepare(
			`INSERT INTO file_analysis (file_id, version, status, file_size, file_mtime_ms, duration_ms, bpm,
			   grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform, error, attempts, analysed_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
			 ON CONFLICT (file_id) DO UPDATE SET
			   version = excluded.version, status = excluded.status, file_size = excluded.file_size,
			   file_mtime_ms = excluded.file_mtime_ms, duration_ms = excluded.duration_ms, bpm = excluded.bpm,
			   grid_period_ms = excluded.grid_period_ms, grid_offset_ms = excluded.grid_offset_ms,
			   grid_bar_phase = excluded.grid_bar_phase, grid_shift_ms = excluded.grid_shift_ms,
			   has_waveform = excluded.has_waveform, error = excluded.error,
			   attempts = CASE WHEN excluded.status = 'failed' THEN file_analysis.attempts ELSE 0 END,
			   analysed_at = excluded.analysed_at`,
		)
		.run(
			fileId, ANALYSIS_VERSION, a ? a.status : 'failed', file.size, file.mtimeMs, a?.durationMs ?? null, a?.bpm ?? null,
			a?.grid?.periodMs ?? null, a?.grid?.offsetMs ?? null, a?.grid?.barPhase ?? null, a?.grid?.shiftMs ?? null,
			hasWaveform, 'failed' in result ? result.failed : null,
		);
	noteQuietChanges(r.changes);
}

/** A worker died on this file: count it, so a file that kills workers stops being retried. */
export function noteWorkerDeath(db: Database, fileId: string, file: { size: number; mtimeMs: number }): void {
	const r = db
		.prepare(
			`INSERT INTO file_analysis (file_id, version, status, file_size, file_mtime_ms, error, attempts)
			 VALUES (?, ?, 'failed', ?, ?, 'analysis worker stopped', 1)
			 ON CONFLICT (file_id) DO UPDATE SET
			   status = 'failed', error = 'analysis worker stopped', version = excluded.version,
			   attempts = CASE WHEN file_analysis.file_size = excluded.file_size AND file_analysis.file_mtime_ms = excluded.file_mtime_ms
			                   THEN file_analysis.attempts + 1 ELSE 1 END,
			   file_size = excluded.file_size, file_mtime_ms = excluded.file_mtime_ms`,
		)
		.run(fileId, ANALYSIS_VERSION, file.size, file.mtimeMs);
	noteQuietChanges(r.changes);
}

interface Row {
	file_id: string; version: number; status: AnalysisStatus; file_size: number | null; file_mtime_ms: number | null;
	duration_ms: number | null; bpm: number | null; grid_period_ms: number | null; grid_offset_ms: number | null;
	grid_bar_phase: number | null; grid_shift_ms: number | null; has_waveform: number; error: string | null; attempts: number;
}

export function loadAnalysis(db: Database, fileId: string, opts: { waveforms?: boolean } = {}): StoredAnalysis | null {
	const r = db.prepare(`SELECT * FROM file_analysis WHERE file_id = ?`).get(fileId) as Row | null;
	if (!r) return null;
	let waveforms: Waveforms | null = null;
	if (r.has_waveform && opts.waveforms !== false && existsSync(waveformPath(fileId))) {
		try {
			waveforms = decodeWaveforms(readFileSync(waveformPath(fileId)));
		} catch {
			waveforms = null;
		}
	}
	return {
		fileId: r.file_id, version: r.version, status: r.status, fileSize: r.file_size, fileMtimeMs: r.file_mtime_ms,
		durationMs: r.duration_ms, bpm: r.bpm, error: r.error, attempts: r.attempts, waveforms,
		grid: r.grid_period_ms != null
			? { periodMs: r.grid_period_ms, offsetMs: r.grid_offset_ms!, barPhase: r.grid_bar_phase!, shiftMs: r.grid_shift_ms! }
			: null,
	};
}
