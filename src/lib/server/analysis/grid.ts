/**
 * Fixed beat grids: one tempo and a phase, the only kind of grid in the
 * library's rekordbox analysis and all a CDJ uses. Built by fitting the beats a
 * tracker reports, so a missed or doubled beat doesn't bend the grid.
 */
import type { GridSpec } from '../../deck/types';
import { ffprobePath } from '../ffmpeg';

export interface Grid {
	periodMs: number;
	/** Time of the beat nearest zero; beat k is at offset + k·period. */
	offsetMs: number;
	inliers: number;
}

/**
 * The fixed grid that best explains a beat list. Searches tempo near the median
 * beat interval for the period whose phases agree most (the length of the mean
 * phase vector), which shrugs off skipped, doubled and stray beats, then refines
 * by least squares over the beats within a quarter beat of that grid.
 */
export function fitGrid(beats: number[]): Grid | null {
	if (beats.length < 8) return null;
	// Start from the most common beat interval, not the median: a tracker that
	// counts half the track at double time (it happens) drags the median off
	// both real intervals, and the search below would never reach the right one.
	const bins = new Map<number, number>();
	for (let i = 1; i < beats.length; i++) {
		const bin = Math.round((beats[i] - beats[i - 1]) / 10);
		for (const b of [bin - 1, bin, bin + 1]) bins.set(b, (bins.get(b) ?? 0) + (b === bin ? 2 : 1));
	}
	const mode = [...bins].reduce((a, b) => (b[1] > a[1] ? b : a))[0] * 10;
	let best = { r: -1, period: mode, phase: 0 };
	for (let period = mode * 0.94; period <= mode * 1.06; period += 0.02) {
		let c = 0;
		let s = 0;
		for (const b of beats) {
			const th = (2 * Math.PI * b) / period;
			c += Math.cos(th);
			s += Math.sin(th);
		}
		const r = Math.hypot(c, s) / beats.length;
		if (r > best.r) best = { r, period, phase: Math.atan2(s, c) };
	}
	let period = best.period;
	let anchor = ((best.phase / (2 * Math.PI)) * period + period) % period;
	let used: number[] = [];
	for (let pass = 0; pass < 3; pass++) {
		const pts = beats
			.map((b) => ({ k: Math.round((b - anchor) / period), b }))
			.filter(({ k, b }) => Math.abs(b - (anchor + k * period)) < period / 4);
		if (pts.length < 8) return null;
		const n = pts.length;
		const mk = pts.reduce((s, p) => s + p.k, 0) / n;
		const mb = pts.reduce((s, p) => s + p.b, 0) / n;
		const sxy = pts.reduce((s, p) => s + (p.k - mk) * (p.b - mb), 0);
		const sxx = pts.reduce((s, p) => s + (p.k - mk) ** 2, 0);
		period = sxy / sxx;
		anchor = mb - mk * period;
		used = pts.map((p) => p.b);
	}
	const offset = ((anchor % period) + period) % period;
	return { periodMs: period, offsetMs: offset, inliers: used.length / beats.length };
}

/** How far from a whole BPM a fitted tempo may sit and still be tried at the whole one. */
const SNAP_WITHIN_BPM = 0.1;
/** The whole BPM may lose at most this share of the tracker's beats from within 25 ms of the grid. */
const SNAP_MAX_LOSS = 0.005;

/**
 * Most music is made at a whole BPM, but the fitted tempo carries the tracker's
 * jitter: 124.97 for a track made at 125, which drifts the grid by the end of
 * the track. When the nearest whole BPM (after folding into rekordbox's range,
 * where tempos are read) keeps as many of the tracker's beats on the grid, use
 * it, with the phase refitted at that tempo. Live-played records that really
 * sit between whole numbers lose beats at the whole one and keep their own.
 */
export function snapToWholeBpm(fitted: Grid, beatsMs: number[], downbeatsMs: number[]): Grid {
	const folded = foldGrid(fitted, downbeatsMs);
	const fold = folded.periodMs / fitted.periodMs;
	const bpm = 60000 / folded.periodMs;
	const whole = Math.round(bpm);
	// Already whole to the hundredth (what's stored and shown): nothing to gain, and refitting would only nudge the phase.
	if (Math.round(bpm * 100) === whole * 100 || Math.abs(bpm - whole) > SNAP_WITHIN_BPM) return fitted;
	const period = 60000 / whole / fold;
	// Least-squares phase at the fixed tempo, over the beats within a quarter beat, pinned mid-track so the refit centres the small tempo change.
	const mid = beatsMs[Math.floor(beatsMs.length / 2)];
	let anchor = fitted.offsetMs + Math.round((mid - fitted.offsetMs) / fitted.periodMs) * fitted.periodMs;
	for (let pass = 0; pass < 3; pass++) {
		const res = beatsMs
			.map((b) => b - (anchor + Math.round((b - anchor) / period) * period))
			.filter((d) => Math.abs(d) < period / 4);
		if (!res.length) return fitted;
		anchor += res.reduce((s, d) => s + d, 0) / res.length;
	}
	const snapped = { ...fitted, periodMs: period, offsetMs: ((anchor % period) + period) % period };
	return gridConfidence(snapped, beatsMs) >= gridConfidence(fitted, beatsMs) - SNAP_MAX_LOSS ? snapped : fitted;
}

/** How well a tracker's beats fit a fitted (unfolded) grid: the share within 25 ms of a grid line. beat_this works in 20 ms frames. */
export function gridConfidence(g: Grid, beatsMs: number[]): number {
	if (!beatsMs.length) return 0;
	const on = beatsMs.filter((b) => Math.abs(b - (g.offsetMs + Math.round((b - g.offsetMs) / g.periodMs) * g.periodMs)) <= 25).length;
	return on / beatsMs.length;
}

/** Below this, the deck says "grid unsure". Calibrated on the 300-track sample against rekordbox (docs/CONTEXT.md, "Track deck"). */
export { GRID_UNSURE_BELOW } from '../../deck/prep';

/**
 * Which beat of four the bar starts on: the grid position (mod 4) that most of
 * the tracker's downbeats land on. 0 when there are no downbeats to go on.
 */
export function barPhase(grid: Grid, downbeatsMs: number[]): number {
	const votes = [0, 0, 0, 0];
	for (const d of downbeatsMs) {
		const k = Math.round((d - grid.offsetMs) / grid.periodMs);
		votes[((k % 4) + 4) % 4]++;
	}
	return votes.indexOf(Math.max(...votes));
}

/** rekordbox's tempo range, as the library's grids show it: 70 to just under 180 BPM. */
const MIN_BPM = 70;
const MAX_BPM = 180;

/**
 * Brings a grid into rekordbox's tempo range by doubling or halving it. When
 * halving, the tracker's downbeats choose which of each pair of beats stays.
 */
export function foldGrid(grid: Grid, downbeatsMs: number[]): Grid {
	let g = grid;
	while (60000 / g.periodMs < MIN_BPM) g = { ...g, periodMs: g.periodMs / 2 };
	while (60000 / g.periodMs >= MAX_BPM) {
		const period = g.periodMs * 2;
		const on = (offset: number) => downbeatsMs.filter((d) => Math.abs(d - offset - Math.round((d - offset) / period) * period) < period / 8).length;
		g = { ...g, periodMs: period, offsetMs: on(g.offsetMs + g.periodMs) > on(g.offsetMs) ? g.offsetMs + g.periodMs : g.offsetMs };
	}
	return g;
}

export interface GridBeat {
	/** 1–4, 1 being the downbeat. */
	beatInBar: number;
	tempoCenti: number;
	timeMs: number;
}

export interface StoredGrid {
	/** Folded into rekordbox's 70–180 BPM range. */
	periodMs: number;
	offsetMs: number;
	/** Which beat of four (mod 4, on the folded grid) starts a bar. */
	barPhase: number;
	/** Moves the grid onto rekordbox's time base for this file (see rekordboxShiftMs). */
	shiftMs: number;
}

/** A fitted grid reduced to what storage needs: folded, phased, and on rekordbox's time base. */
export function storedGrid(fitted: Grid, downbeatsMs: number[], shiftMs: number): StoredGrid {
	const grid = foldGrid(fitted, downbeatsMs);
	return { periodMs: grid.periodMs, offsetMs: grid.offsetMs, barPhase: barPhase(grid, downbeatsMs), shiftMs };
}

/** The tempo written to a stick: hundredths of a BPM. */
export function storedBpm(g: StoredGrid): number {
	return Math.round(6_000_000 / g.periodMs) / 100;
}

/**
 * The grid as rekordbox writes it: every beat from the first at or after zero
 * to the end of the track, tempo in hundredths of a BPM, times in whole ms.
 */
export function beatsFromStored(g: StoredGrid, durationMs: number): GridBeat[] {
	const tempoCenti = Math.round(6_000_000 / g.periodMs);
	const period = 6_000_000 / tempoCenti;
	// Pin the rounded tempo at mid-track, so rounding to 0.01 BPM drifts half as far at either end.
	const mid = Math.round((durationMs / 2 - g.offsetMs) / g.periodMs);
	const anchor = g.offsetMs + mid * g.periodMs + g.shiftMs;
	const out: GridBeat[] = [];
	for (let k = Math.ceil(-anchor / period); anchor + k * period < durationMs; k++) {
		const n = k + mid;
		out.push({ beatInBar: ((((n - g.barPhase) % 4) + 4) % 4) + 1, tempoCenti, timeMs: Math.round(anchor + k * period) });
	}
	return out;
}

/** `shiftMs` moves the grid onto rekordbox's time base (see rekordboxShiftMs). */
export function gridBeats(fitted: Grid, downbeatsMs: number[], durationMs: number, shiftMs = 0): GridBeat[] {
	return beatsFromStored(storedGrid(fitted, downbeatsMs, shiftMs), durationMs);
}

/** The audio stream's start time: the encoder delay ffmpeg (and browsers) drop. 25 ms for a LAME MP3, 48 ms for AAC, 0 without a tag. */
export function probeStartMs(path: string): number {
	const probe = Bun.spawnSync([ffprobePath(), '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', path]);
	return (Number(probe.stdout.toString().trim().replace(/,$/, '')) || 0) * 1000;
}

/** The file's length as ffprobe reads it from the container, without decoding; 0 when it can't tell. */
export function probeDurationMs(path: string): number {
	const probe = Bun.spawnSync([ffprobePath(), '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path]);
	return (Number(probe.stdout.toString().trim()) || 0) * 1000;
}

/**
 * rekordbox's clock runs later than the decoded audio by the encoder delay
 * (rekordbox evidently keeps it) plus what was left over against rekordbox's
 * grids on 300 tracks: about 20 ms more for MP3, about none for AAC. Unmeasured
 * formats get the start time alone. Pure, and applied whenever a shift is
 * needed, so correcting these numbers (BOO-153) needs no re-analysis and never
 * moves a grid edit, which carries no shift.
 */
export function shiftFromStart(startMs: number, path: string): number {
	const ext = path.split('.').at(-1)!.toLowerCase();
	return startMs + (ext === 'mp3' ? 19.6 : ext === 'm4a' || ext === 'aac' ? -1 : 0);
}

export function rekordboxShiftMs(path: string): number {
	return shiftFromStart(probeStartMs(path), path);
}

/** rekordboxShiftMs without blocking the server: for working out many files' offsets (a rekordbox import). */
export async function rekordboxShiftMsAsync(path: string): Promise<number> {
	const probe = Bun.spawn([ffprobePath(), '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', path], { stdout: 'pipe', stderr: 'ignore' });
	const out = await new Response(probe.stdout).text();
	await probe.exited;
	return shiftFromStart((Number(out.trim().replace(/,$/, '')) || 0) * 1000, path);
}

/**
 * A grid edit as a StoredGrid, so `beatsFromStored` writes it: the edit's
 * tempo is already whole hundredths, so the mid-track pin changes nothing and
 * every beat is the edit's own, plus `shiftMs` onto rekordbox's clock.
 */
export function storedFromSpec(s: GridSpec, shiftMs: number): StoredGrid {
	return { periodMs: 6_000_000 / s.tempoCenti, offsetMs: s.firstBeatMs, barPhase: (5 - s.firstBeatInBar) % 4, shiftMs };
}
