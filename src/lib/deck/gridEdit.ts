/**
 * Grid edits as pure maths, shared by the deck store and the server. A grid is
 * one fixed tempo in hundredths of a BPM (what a stick carries) and its first
 * beat at or after zero, on the decoded-audio clock.
 */
import type { DeckGrid, GridSpec } from './types';

/** The BPM resolver's plausible range, 20–400 BPM. */
export const MIN_CENTI = 2000;
export const MAX_CENTI = 40000;

export const periodOf = (tempoCenti: number) => 6_000_000 / tempoCenti;
const mod = (n: number, m: number) => ((n % m) + m) % m;

/** Any beat on a grid, with its place in the bar, moved to the first beat at or after zero. */
export function normalize(beatMs: number, beatInBar: number, tempoCenti: number): GridSpec {
	const p = periodOf(tempoCenti);
	const k = Math.ceil(-beatMs / p - 1e-9);
	return { tempoCenti, firstBeatMs: beatMs + k * p, firstBeatInBar: mod(beatInBar - 1 + k, 4) + 1 };
}

export function validSpec(s: GridSpec): boolean {
	return Number.isInteger(s.tempoCenti) && s.tempoCenti >= MIN_CENTI && s.tempoCenti <= MAX_CENTI
		&& Number.isFinite(s.firstBeatMs) && s.firstBeatMs >= 0 && s.firstBeatMs < periodOf(s.tempoCenti) + 1e-6
		&& Number.isInteger(s.firstBeatInBar) && s.firstBeatInBar >= 1 && s.firstBeatInBar <= 4;
}

export const specOf = (g: DeckGrid): GridSpec => ({ tempoCenti: g.tempoCenti, firstBeatMs: g.firstBeatMs, firstBeatInBar: g.firstBeatInBar });

export const toDeckGrid = (s: GridSpec, source: DeckGrid['source']): DeckGrid => ({
	periodMs: periodOf(s.tempoCenti), firstBeatMs: s.firstBeatMs, firstBeatInBar: s.firstBeatInBar, bpm: s.tempoCenti / 100, tempoCenti: s.tempoCenti, source,
});

export const nudge = (s: GridSpec, deltaMs: number): GridSpec => normalize(s.firstBeatMs + deltaMs, s.firstBeatInBar, s.tempoCenti);

export function nearestBeat(s: GridSpec, ms: number): { ms: number; inBar: number } {
	const p = periodOf(s.tempoCenti);
	const k = Math.round((ms - s.firstBeatMs) / p);
	return { ms: s.firstBeatMs + k * p, inBar: mod(s.firstBeatInBar - 1 + k, 4) + 1 };
}

/** The bar line nearest `ms`: from the nearest beat back to its bar line, or the next one if that's nearer. */
function nearestBar(s: GridSpec, ms: number): number {
	const p = periodOf(s.tempoCenti);
	const b = nearestBeat(s, ms);
	const back = b.ms - (b.inBar - 1) * p;
	return ms - back > 2 * p ? back + 4 * p : back;
}

/** A new tempo anchored at a bar line; null when it would leave 20–400 BPM. */
function retempo(tempoCenti: number, barMs: number): GridSpec | null {
	const c = Math.round(tempoCenti);
	if (!(c >= MIN_CENTI && c <= MAX_CENTI)) return null;
	return normalize(barMs, 1, c);
}

export const halve = (s: GridSpec, aroundMs: number) => retempo(s.tempoCenti / 2, nearestBar(s, aroundMs));
export const double = (s: GridSpec, aroundMs: number) => retempo(s.tempoCenti * 2, nearestBar(s, aroundMs));

/** A typed tempo, keeping the beat nearest the playhead (and its bar place) where it is. With no grid, bar 1 goes at the playhead. */
export function withBpm(s: GridSpec | null, bpm: number, aroundMs: number): GridSpec | null {
	if (!Number.isFinite(bpm)) return null;
	const c = Math.round(bpm * 100);
	if (!(c >= MIN_CENTI && c <= MAX_CENTI)) return null;
	if (!s) return normalize(aroundMs, 1, c);
	const b = nearestBeat(s, aroundMs);
	return normalize(b.ms, b.inBar, c);
}

/**
 * The bar 1 you placed, if the grid still has a bar line there (within 1 ms): typed tempos and
 * halve/double turn around it instead of the playhead, so bar 1 stays where you put it (BOO-299).
 */
export function placedBarOne(s: GridSpec | null, ms: number | null): number | null {
	if (!s || ms === null) return null;
	const b = nearestBeat(s, ms);
	return b.inBar === 1 && Math.abs(b.ms - ms) <= 1 ? ms : null;
}

/** Shift the grid so a beat sits exactly at `ms`, and make that beat bar 1. */
export function barOneAt(s: GridSpec, ms: number): GridSpec {
	return normalize(ms, 1, s.tempoCenti);
}
