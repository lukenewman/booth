/**
 * Booth's per-file analysis in the database (file_analysis), with waveforms as
 * files beside it. The server is the only writer; workers hand over a temp
 * waveform file, renamed into place in the same call that writes its row, so a
 * crash never leaves a waveform without its row trusted as current.
 */
import type { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { noteQuietChanges } from '../db/quietWrites';
import { shiftFromStart, type StoredGrid } from './grid';
import { decodeWaveforms, type Waveforms } from './waveform';
import { ANALYSIS_VERSION, type FileAnalysis } from './analyzeFile';

/** Reads process.env, not $lib/server/env: scripts and the worker run outside SvelteKit. */
export function analysisDir(): string {
	return process.env.BOOTH_ANALYSIS_PATH || join(homedir(), '.booth/analysis');
}

export function waveformPath(fileId: string): string {
	return join(analysisDir(), `${fileId}.wave`);
}

export type AnalysisStatus = 'ok' | 'no_pulse' | 'no_grid' | 'mix' | 'failed';

export interface StoredAnalysis {
	fileId: string;
	version: number;
	status: AnalysisStatus;
	fileSize: number | null;
	fileMtimeMs: number | null;
	durationMs: number | null;
	bpm: number | null;
	grid: StoredGrid | null;
	/** The encoder delay; null for files analysed before version 2. */
	startMs: number | null;
	/** How well Booth's beats fit its grid, 0–1; null before version 2. */
	confidence: number | null;
	/** Booth's key ("Am", "F#"); null for files analysed before BOO-143, a mix, or too little to tell. */
	key: string | null;
	/** Correlation with the winning key's profile, −1–1 (BOO-143). */
	keyConfidence: number | null;
	/** The shift onto rekordbox's clock: worked out from the start time and format when known, else as stored. */
	shiftMs: number | null;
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
	tookMs?: number,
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
			   grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, start_ms, grid_confidence, key, key_confidence, has_waveform, error, took_ms, attempts, analysed_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
			 ON CONFLICT (file_id) DO UPDATE SET
			   version = excluded.version, status = excluded.status, file_size = excluded.file_size,
			   file_mtime_ms = excluded.file_mtime_ms, duration_ms = excluded.duration_ms, bpm = excluded.bpm,
			   grid_period_ms = excluded.grid_period_ms, grid_offset_ms = excluded.grid_offset_ms,
			   grid_bar_phase = excluded.grid_bar_phase, grid_shift_ms = excluded.grid_shift_ms,
			   start_ms = excluded.start_ms, grid_confidence = excluded.grid_confidence,
			   key = excluded.key, key_confidence = excluded.key_confidence,
			   has_waveform = excluded.has_waveform, error = excluded.error, took_ms = excluded.took_ms,
			   attempts = CASE WHEN excluded.status = 'failed' THEN file_analysis.attempts ELSE 0 END,
			   analysed_at = excluded.analysed_at`,
		)
		.run(
			fileId, ANALYSIS_VERSION, a ? a.status : 'failed', file.size, file.mtimeMs, a?.durationMs ?? null, a?.bpm ?? null,
			a?.grid?.periodMs ?? null, a?.grid?.offsetMs ?? null, a?.grid?.barPhase ?? null, a?.grid?.shiftMs ?? null,
			a?.startMs ?? null, a?.confidence ?? null, a?.key?.key ?? null, a?.key?.confidence ?? null, hasWaveform, 'failed' in result ? result.failed : null,
			a ? (tookMs ?? null) : null,
		);
	noteQuietChanges(r.changes);
}

/**
 * Another file holding exactly the same audio (same fingerprint, the coded stream's hash) whose
 * analysis is current: a takeover's copy and its original, say. Its result is the file's result,
 * byte for byte, so it can be taken over instead of decoded again. Only files whose row matches
 * what's on disk count, on both sides: a stale row may carry a stale fingerprint.
 */
export function sameAudioDonor(db: Database, fileId: string, file: { size: number; mtimeMs: number }): string | null {
	const r = db
		.prepare(
			`SELECT d.id, a.has_waveform FROM audio_file f
			   JOIN audio_file d ON d.fingerprint = f.fingerprint AND d.id <> f.id
			   JOIN file_analysis a ON a.file_id = d.id
			  WHERE f.id = ? AND f.fingerprint IS NOT NULL AND f.size = ? AND ABS(f.mtime_ms - ?) <= 1
			    AND a.version = ? AND a.status <> 'failed'
			    AND a.file_size = d.size AND ABS(a.file_mtime_ms - d.mtime_ms) <= 1
			  ORDER BY a.analysed_at DESC`,
		)
		.all(fileId, file.size, file.mtimeMs, ANALYSIS_VERSION) as { id: string; has_waveform: number }[];
	return r.find((d) => !d.has_waveform || existsSync(waveformPath(d.id)))?.id ?? null;
}

/** Give a file the donor's analysis and a copy of its waveform, recorded against this file's size and time. */
export function adoptAnalysis(db: Database, fileId: string, donorId: string, file: { size: number; mtimeMs: number }): void {
	const tmp = waveformPath(fileId) + '.adopt';
	const hasWave = (db.prepare(`SELECT has_waveform FROM file_analysis WHERE file_id = ?`).get(donorId) as { has_waveform: number } | null)?.has_waveform;
	if (hasWave) {
		mkdirSync(dirname(tmp), { recursive: true });
		copyFileSync(waveformPath(donorId), tmp);
		renameSync(tmp, waveformPath(fileId));
	} else rmSync(waveformPath(fileId), { force: true });
	const r = db
		.prepare(
			`INSERT INTO file_analysis (file_id, version, status, file_size, file_mtime_ms, duration_ms, bpm,
			   grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, start_ms, grid_confidence, key, key_confidence, has_waveform, error, took_ms, attempts, analysed_at)
			 SELECT ?, version, status, ?, ?, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms,
			        start_ms, grid_confidence, key, key_confidence, has_waveform, NULL, NULL, 0, strftime('%Y-%m-%dT%H:%M:%fZ','now')
			   FROM file_analysis WHERE file_id = ?
			 ON CONFLICT (file_id) DO UPDATE SET
			   version = excluded.version, status = excluded.status, file_size = excluded.file_size,
			   file_mtime_ms = excluded.file_mtime_ms, duration_ms = excluded.duration_ms, bpm = excluded.bpm,
			   grid_period_ms = excluded.grid_period_ms, grid_offset_ms = excluded.grid_offset_ms,
			   grid_bar_phase = excluded.grid_bar_phase, grid_shift_ms = excluded.grid_shift_ms,
			   start_ms = excluded.start_ms, grid_confidence = excluded.grid_confidence,
			   key = excluded.key, key_confidence = excluded.key_confidence,
			   has_waveform = excluded.has_waveform, error = NULL, took_ms = NULL, attempts = 0,
			   analysed_at = excluded.analysed_at`,
		)
		.run(fileId, file.size, file.mtimeMs, donorId);
	noteQuietChanges(r.changes);
}

/** A worker died on this file: count it, so a file that kills workers stops being retried. */
export function noteWorkerDeath(db: Database, fileId: string, file: { size: number; mtimeMs: number }): void {
	const r = db
		.prepare(
			`INSERT INTO file_analysis (file_id, version, status, file_size, file_mtime_ms, error, attempts)
			 VALUES (?, ?, 'failed', ?, ?, 'analysis worker stopped', 1)
			 ON CONFLICT (file_id) DO UPDATE SET
			   status = 'failed', error = 'analysis worker stopped', took_ms = NULL, version = excluded.version,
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
	grid_bar_phase: number | null; grid_shift_ms: number | null; start_ms: number | null; grid_confidence: number | null;
	key?: string | null; key_confidence?: number | null; has_waveform: number; error: string | null; attempts: number;
}

export function loadAnalysis(db: Database, fileId: string, opts: { waveforms?: boolean } = {}): StoredAnalysis | null {
	const r = db
		.prepare(`SELECT fa.*, af.path FROM file_analysis fa LEFT JOIN audio_file af ON af.id = fa.file_id WHERE fa.file_id = ?`)
		.get(fileId) as (Row & { path: string | null }) | null;
	if (!r) return null;
	const shiftMs = r.start_ms != null && r.path ? shiftFromStart(r.start_ms, r.path) : r.grid_shift_ms;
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
		startMs: r.start_ms ?? null, confidence: r.grid_confidence ?? null,
		key: r.key ?? null, keyConfidence: r.key_confidence ?? null, shiftMs: shiftMs ?? null,
		grid: r.grid_period_ms != null
			? { periodMs: r.grid_period_ms, offsetMs: r.grid_offset_ms!, barPhase: r.grid_bar_phase!, shiftMs: shiftMs ?? 0 }
			: null,
	};
}
