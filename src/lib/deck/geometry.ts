/** Geometry for the deck's canvases. Times are ms on the audio element's time base. */
import type { DeckCue, DeckGrid } from './types';

export interface Viewport { startMs: number; endMs: number; widthPx: number }

export const ZOOM_SPANS_MS = [32000, 16000, 8000, 4000, 2000, 1000, 500, 250] as const;
export const DEFAULT_SPAN_INDEX = 2;
const COLUMN_MS = 1000 / 150;

export function scrollViewport(playheadMs: number, spanMs: number, widthPx: number, playheadFrac = 0.4): Viewport {
	const startMs = playheadMs - spanMs * playheadFrac;
	return { startMs, endMs: startMs + spanMs, widthPx };
}

export const msToX = (v: Viewport, ms: number) => ((ms - v.startMs) / (v.endMs - v.startMs)) * v.widthPx;
export const xToMs = (v: Viewport, x: number) => v.startMs + (x / v.widthPx) * (v.endMs - v.startMs);

export function beatsIn(grid: DeckGrid, startMs: number, endMs: number): { ms: number; bar: boolean }[] {
	const out: { ms: number; bar: boolean }[] = [];
	const first = Math.max(0, Math.ceil((startMs - grid.firstBeatMs) / grid.periodMs - 1e-9));
	for (let k = first; ; k++) {
		const ms = grid.firstBeatMs + k * grid.periodMs;
		if (ms > endMs + 1e-6) break;
		out.push({ ms, bar: (grid.firstBeatInBar - 1 + k) % 4 === 0 });
	}
	return out;
}

export const cuesIn = (cues: DeckCue[], startMs: number, endMs: number) => cues.filter((c) => c.ms >= startMs && c.ms <= endMs);

/**
 * True once a stored column (1/150 s) spans more than a few pixels: draw from the
 * decoded audio instead. A column a pixel or two wide still reads fine, and
 * decoding means fetching the whole file, so it waits until you really zoom in.
 */
const DECODE_AT_COLUMN_PX = 4;
export const needsDecoded = (v: Viewport) => (v.endMs - v.startMs) / v.widthPx < COLUMN_MS / DECODE_AT_COLUMN_PX;

export function columnRange(v: Viewport, columns: number): [number, number] {
	const a = Math.max(0, Math.floor(v.startMs / COLUMN_MS));
	const b = Math.min(columns, Math.ceil(v.endMs / COLUMN_MS));
	return [a, Math.max(a, b)];
}
