/** Booth's cues as pure data: checks here; the editing maths is added with the deck controls. */
import type { DeckCue } from './types';
import { HOT_CUE_PALETTE } from './cuePalette';

export const HOT_CUES = 8;
export const MAX_MEMORY_CUES = 64;
export const MAX_CUE_NAME = 64;

const inPalette = (rgb: [number, number, number]) => HOT_CUE_PALETTE.some((p) => p.rgb[0] === rgb[0] && p.rgb[1] === rgb[1] && p.rgb[2] === rgb[2]);

export function validCues(list: unknown): list is DeckCue[] {
	if (!Array.isArray(list)) return false;
	const pads = new Set<number>();
	let memory = 0;
	for (const c of list as DeckCue[]) {
		if (!c || typeof c !== 'object') return false;
		if (!Number.isInteger(c.num) || c.num < -1 || c.num >= HOT_CUES) return false;
		if (!Number.isFinite(c.ms) || c.ms < 0 || c.ms > 6 * 3600_000) return false;
		if (typeof c.name !== 'string' || c.name.length > MAX_CUE_NAME) return false;
		if (c.rgb !== null && !(Array.isArray(c.rgb) && c.rgb.length === 3 && c.num >= 0 && inPalette(c.rgb))) return false;
		if (c.num >= 0) { if (pads.has(c.num)) return false; pads.add(c.num); }
		else if (++memory > MAX_MEMORY_CUES) return false;
	}
	return true;
}
