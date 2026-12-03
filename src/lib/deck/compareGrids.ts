/**
 * Booth's beat grid against rekordbox's for one track, both on the decoded-audio
 * clock: do the beats line up, and if not, which way do they differ. Pure; the deck
 * route builds the two beat lists.
 */
export interface Beat { ms: number; inBar: number }
/** One rekordbox tempo section, already on the decoded-audio clock. */
export interface Section { startMs: number; bpm: number; beatInBar: number }
export type GridDiff = 'agree' | 'bar1' | 'tempo' | 'drift' | 'half_beat' | 'offset';
export interface GridComparison {
	diff: GridDiff;
	relation: 'same' | 'double' | 'half' | 'other';
	/** Share of the slower grid's beats within 25 ms of the other grid, 0-1. */
	aligned: number;
	/** Share of the slower grid's bar lines on the other grid's bar lines, 0-1. */
	barAligned: number;
	/** Median signed gap from rekordbox's beats to the nearest Booth beat, ms (+ = rekordbox later). */
	medianGapMs: number;
	boothBpm: number;
	rekordboxBpm: number;
}

export const ALIGN_MS = 25;
export const LINE_UP = 0.95;
const MIN_BEATS = 8;

/** Beats of a fixed grid from its first beat to the end of the track. */
export function beatsOfGrid(g: { firstBeatMs: number; firstBeatInBar: number; periodMs: number }, durationMs: number): Beat[] {
	return sectionBeats(g.firstBeatMs, g.firstBeatInBar, g.periodMs, durationMs);
}

function sectionBeats(startMs: number, beatInBar: number, periodMs: number, endMs: number): Beat[] {
	const out: Beat[] = [];
	if (!(periodMs > 0)) return out;
	for (let i = 0; ; i++) {
		const ms = startMs + i * periodMs;
		if (ms >= endMs) break;
		out.push({ ms, inBar: ((beatInBar - 1 + i) % 4) + 1 });
	}
	return out;
}

/** Beats of rekordbox's tempo sections: each runs until the next starts, the last to the end of the track. */
export function beatsOfSections(sections: Section[], durationMs: number): Beat[] {
	const out: Beat[] = [];
	const sorted = [...sections].sort((a, b) => a.startMs - b.startMs);
	sorted.forEach((s, i) => {
		const end = i + 1 < sorted.length ? sorted[i + 1].startMs : durationMs;
		out.push(...sectionBeats(s.startMs, s.beatInBar, 60000 / s.bpm, Math.min(end, durationMs)));
	});
	return out;
}

export function isVariableTempo(sections: Section[]): boolean {
	return sections.some((s) => Math.abs(s.bpm - sections[0].bpm) > 0.005);
}

/** Distance from x to the nearest of the sorted times (signed: nearest minus x). */
function nearest(sorted: number[], x: number): number {
	let lo = 0;
	let hi = sorted.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (sorted[mid] < x) lo = mid + 1;
		else hi = mid;
	}
	const a = lo > 0 ? sorted[lo - 1] - x : Infinity;
	const b = lo < sorted.length ? sorted[lo] - x : Infinity;
	return Math.abs(a) <= Math.abs(b) ? a : b;
}

/** Share of `of` within ALIGN_MS of `to` (both sorted). */
function share(of: number[], to: number[]): number {
	if (!of.length) return 0;
	if (!to.length) return 0;
	let n = 0;
	for (const x of of) if (Math.abs(nearest(to, x)) <= ALIGN_MS) n++;
	return n / of.length;
}

export function compareGrids(booth: Beat[], boothBpm: number, rekordbox: Beat[], rekordboxBpm: number): GridComparison | null {
	if (booth.length < MIN_BEATS || rekordbox.length < MIN_BEATS) return null;
	const ratio = boothBpm / rekordboxBpm;
	const relation: GridComparison['relation'] =
		Math.abs(ratio - 1) < 0.002 ? 'same' : Math.abs(ratio - 2) < 0.004 ? 'double' : Math.abs(ratio - 0.5) < 0.001 ? 'half' : 'other';

	const bt = booth.map((b) => b.ms).sort((a, b) => a - b);
	const rt = rekordbox.map((b) => b.ms).sort((a, b) => a - b);
	const bBars = booth.filter((b) => b.inBar === 1).map((b) => b.ms).sort((a, b) => a - b);
	const rBars = rekordbox.filter((b) => b.inBar === 1).map((b) => b.ms).sort((a, b) => a - b);

	// The slower grid is the one with the lower BPM; at equal tempo, rekordbox's.
	const boothSlower = boothBpm < rekordboxBpm;
	const aligned = boothSlower ? share(bt, rt) : share(rt, bt);
	const barAligned = boothSlower ? share(bBars, rBars) : share(rBars, bBars);

	const gaps = rt.map((x) => -nearest(bt, x)).sort((a, b) => a - b);
	const medianGapMs = gaps[gaps.length >> 1];

	const folded = relation === 'double' ? rekordboxBpm * 2 : relation === 'half' ? rekordboxBpm / 2 : rekordboxBpm;
	const period = 60000 / boothBpm;
	let diff: GridDiff;
	if (relation !== 'other' && aligned >= LINE_UP) diff = barAligned >= LINE_UP ? 'agree' : 'bar1';
	else if (relation === 'other') diff = Math.abs(ratio - 1) < 0.01 ? 'drift' : 'tempo';
	else if (aligned >= 0.5) diff = 'drift';
	else if (Math.abs(boothBpm - folded) > 0.02) diff = 'drift';
	else if (Math.abs(Math.abs(medianGapMs) - period / 2) < 0.1 * period) diff = 'half_beat';
	else diff = 'offset';

	return { diff, relation, aligned, barAligned, medianGapMs, boothBpm, rekordboxBpm };
}

export const disagrees = (c: GridComparison) => c.diff !== 'agree' && c.diff !== 'bar1';
