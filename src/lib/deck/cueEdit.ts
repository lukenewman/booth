/** Booth's cues as pure data: checks, and the deck's edits (set, add, rename, recolour, move, delete). */
import type { DeckCue, GridSpec } from './types';
import { nearestBeat } from './gridEdit';

export const HOT_CUES = 8;
export const MAX_MEMORY_CUES = 64;
export const MAX_CUE_NAME = 64;
/**
 * rekordbox's clock runs later than the deck's, so its cue at the very start
 * shows a little before zero here (the shift, tens of ms); the first edit
 * copies it over as shown. The stick writer adds the shift back.
 */
const EARLIEST_MS = -1000;

/**
 * Any colour: rekordbox's export carries colours outside its 16 hot cue colours,
 * and the first edit copies them over as shown. The menu offers the 16; the stick
 * writer sends the nearest of them.
 */
const isColour = (rgb: unknown) => Array.isArray(rgb) && rgb.length === 3 && rgb.every((x) => Number.isInteger(x) && x >= 0 && x <= 255);

export function validCues(list: unknown): list is DeckCue[] {
	if (!Array.isArray(list)) return false;
	const pads = new Set<number>();
	let memory = 0;
	for (const c of list as DeckCue[]) {
		if (!c || typeof c !== 'object') return false;
		if (!Number.isInteger(c.num) || c.num < -1 || c.num >= HOT_CUES) return false;
		if (!Number.isFinite(c.ms) || c.ms < EARLIEST_MS || c.ms > 6 * 3600_000) return false;
		if (typeof c.name !== 'string' || c.name.length > MAX_CUE_NAME) return false;
		if (c.rgb !== null && !(c.num >= 0 && isColour(c.rgb))) return false;
		if (c.end !== undefined && !(Number.isFinite(c.end) && c.end > c.ms && c.end <= 6 * 3600_000)) return false;
		if (c.num >= 0) { if (pads.has(c.num)) return false; pads.add(c.num); }
		else if (++memory > MAX_MEMORY_CUES) return false;
	}
	return true;
}
/** Hot cues by pad; memory cues by time, and by loop end, since a memory cue and a memory loop can share a start. */
export type CueRef = { num: number; ms: number; end?: number };
const SAME_SPOT_MS = 1;

export const hotLetter = (num: number) => 'ABCDEFGH'[num] ?? '?';
const isRef = (c: DeckCue, ref: CueRef) => (ref.num >= 0 ? c.num === ref.num : c.num < 0 && Math.abs(c.ms - ref.ms) < 1e-6 && c.end === ref.end);
export const cueAt = (cues: DeckCue[], ref: CueRef) => cues.find((c) => isRef(c, ref));
export const hotCue = (cues: DeckCue[], num: number) => cues.find((c) => c.num === num);
export const memoryCues = (cues: DeckCue[]) => cues.filter((c) => c.num < 0).sort((a, b) => a.ms - b.ms || (a.end ?? 0) - (b.end ?? 0));
export const sortCues = (cues: DeckCue[]) => [...cues.filter((c) => c.num >= 0).sort((a, b) => a.num - b.num), ...memoryCues(cues)];

/** Where a new or moved cue goes: the nearest beat of the shown grid, or exactly here with Shift or without a grid. */
export function placeMs(grid: GridSpec | null, ms: number, exact: boolean): number {
	// To the 0.1 ms the server stores, so a saved cue still matches the one on screen.
	const r = (x: number) => Math.round(x * 10) / 10;
	const at = Math.max(0, ms);
	if (exact || !grid) return r(at);
	const b = nearestBeat(grid, at).ms;
	return r(b < 0 ? b + 6_000_000 / grid.tempoCenti : b);
}

/**
 * Where "Move to playhead" puts a cue at `fromMs`: as placeMs, except that when the
 * nearest beat is the one the cue already sits on, it takes the next beat towards
 * the playhead, so moving never silently does nothing.
 */
export function moveTargetMs(grid: GridSpec | null, ms: number, fromMs: number, exact: boolean): number {
	const to = placeMs(grid, ms, exact);
	if (exact || !grid || Math.abs(to - fromMs) >= 1 || Math.abs(ms - fromMs) < 1) return to;
	const beat = 6_000_000 / grid.tempoCenti;
	return placeMs(grid, ms < fromMs ? to - beat : to + beat, false);
}

const memoryTaken = (cues: DeckCue[], ms: number, except?: CueRef) => cues.some((c) => c.num < 0 && c.end === undefined && Math.abs(c.ms - ms) < SAME_SPOT_MS && !(except && isRef(c, except)));

export function setHot(cues: DeckCue[], num: number, ms: number): DeckCue[] {
	const old = hotCue(cues, num);
	return sortCues([...cues.filter((c) => c.num !== num), { num, ms, name: old?.name ?? '', rgb: old?.rgb ?? null }]);
}

export function addMemory(cues: DeckCue[], ms: number): DeckCue[] {
	if (memoryTaken(cues, ms) || memoryCues(cues).length >= MAX_MEMORY_CUES) return cues;
	return sortCues([...cues, { num: -1, ms, name: '', rgb: null }]);
}

const change = (cues: DeckCue[], ref: CueRef, f: (c: DeckCue) => DeckCue) => sortCues(cues.map((c) => (isRef(c, ref) ? f(c) : c)));

export const renameCue = (cues: DeckCue[], ref: CueRef, name: string) => change(cues, ref, (c) => ({ ...c, name: name.trim().slice(0, MAX_CUE_NAME) }));
export const recolourCue = (cues: DeckCue[], ref: CueRef, rgb: DeckCue['rgb']) => (ref.num < 0 ? cues : change(cues, ref, (c) => ({ ...c, rgb })));
export function moveCue(cues: DeckCue[], ref: CueRef, ms: number): DeckCue[] {
	if (ref.num < 0 && memoryTaken(cues, ms, ref)) return cues;
	// A moved loop becomes a plain cue: Booth can't set its length.
	return change(cues, ref, ({ end: _end, ...c }) => ({ ...c, ms }));
}
export const deleteCue = (cues: DeckCue[], ref: CueRef) => cues.filter((c) => !isRef(c, ref));
