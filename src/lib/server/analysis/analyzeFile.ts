/**
 * Everything Booth makes for one audio file, from one decode: the beat
 * tracker's grid (when this machine can run it) and the waveforms. No database:
 * this runs in the analysis worker.
 */
import { decodeWhole } from './decode';
import { BEAT_RATE, logMelSpectrogram, pickBeats, trackLogits, type BeatModel } from './beats';
import { fitGrid, gridConfidence, probeDurationMs, probeStartMs, shiftFromStart, snapToWholeBpm, storedBpm, storedGrid, type StoredGrid } from './grid';
import { waveforms, type Waveforms } from './waveform';
import { analyzeKey, type DetectedKey } from './key'; // measured at 22050 Hz, which BEAT_RATE is

/**
 * Bump when the analysis changes enough that stored results should be redone.
 * 2: grid confidence and the encoder delay (BOO-145).
 *
 * Booth's key (BOO-143) came without a bump: files analysed before it have no
 * key until the next one, which waits on BOO-314's listening check.
 */
export const ANALYSIS_VERSION = 2;

/**
 * Longer than this, a file is a DJ mix: skipped before decoding. Decoding a
 * multi-hour mix whole runs the worker out of memory, and a mix has no one
 * grid. Luke's longest track is 20 minutes, his shortest mix 47.
 */
export const MIX_MS = 30 * 60_000;

/** Below this share of beats on the fitted grid there's no steady pulse to grid. */
const MIN_INLIERS = 0.5;

export interface FileAnalysis {
	status: 'ok' | 'no_pulse' | 'no_grid' | 'mix';
	durationMs: number;
	grid: StoredGrid | null;
	bpm: number | null;
	/** The encoder delay ffmpeg drops (ffprobe's start time), so the shift onto rekordbox's clock can be worked out later. */
	startMs: number;
	/** How well the tracker's beats fit the fitted grid, 0–1; null when there was no tracker. */
	confidence: number | null;
	/** Booth's key; null for a mix or a file too short or silent to tell. */
	key: DetectedKey | null;
	/** Null for a mix. */
	waveforms: Waveforms | null;
}

export async function analyzeFile(path: string, model: BeatModel | null): Promise<FileAnalysis> {
	const probedMs = probeDurationMs(path);
	if (probedMs > MIX_MS) return { status: 'mix', durationMs: Math.round(probedMs), grid: null, bpm: null, startMs: probeStartMs(path), confidence: null, key: null, waveforms: null };
	const samples = await decodeWhole(path, BEAT_RATE);
	const durationMs = Math.round((samples.length / BEAT_RATE) * 1000);
	const w = waveforms(samples, BEAT_RATE);
	const key = analyzeKey(samples);
	const startMs = probeStartMs(path);
	if (!model) return { status: 'no_grid', durationMs, grid: null, bpm: null, startMs, confidence: null, key, waveforms: w };
	const { beats, downbeats } = pickBeats(await trackLogits(logMelSpectrogram(samples), model));
	const beatMs = beats.map((b) => b * 1000);
	const fitted = fitGrid(beatMs);
	if (!fitted || fitted.inliers < MIN_INLIERS) return { status: 'no_pulse', durationMs, grid: null, bpm: null, startMs, confidence: fitted ? gridConfidence(fitted, beatMs) : null, key, waveforms: w };
	const downbeatMs = downbeats.map((d) => d * 1000);
	const snapped = snapToWholeBpm(fitted, beatMs, downbeatMs);
	const grid = storedGrid(snapped, downbeatMs, shiftFromStart(startMs, path));
	return { status: 'ok', durationMs, grid, bpm: storedBpm(grid), startMs, confidence: gridConfidence(snapped, beatMs), key, waveforms: w };
}
