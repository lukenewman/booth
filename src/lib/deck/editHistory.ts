/** Undo steps and debounced saves for the deck's edits (grid and cues). Plain TS so Bun can test it. */
import type { GridEditKind, GridSpec } from './types';

/** `trackId` rides along with a save so a flush after switching track still names the right track. */
export interface EditState { spec: GridSpec | null; kind: GridEditKind | null; trackId?: string; /** A pick in compare mode names whose grid it is. */ base?: 'booth' | 'rekordbox' }

export function history<T>(limit = 20) {
	let steps: T[] = [];
	return {
		push(s: T) { steps = [...steps, s].slice(-limit); },
		pop() { return steps.pop(); },
		clear() { steps = []; },
		get size() { return steps.length; },
	};
}

/**
 * Debounced saves, latest value per key; `flush()` sends what's pending now.
 * Each send gets a sequence number; `isLatest(key, seq)` says whether a response
 * is still the newest for that key, so a slow older save can't land over a newer one.
 */
export function saver<T>(send: (key: string, value: T, seq: number) => Promise<void>, idleMs = 400) {
	const waiting = new Map<string, { value: T; timer: ReturnType<typeof setTimeout> }>();
	const latest = new Map<string, number>();
	let next = 0;
	const fire = (key: string) => {
		const w = waiting.get(key);
		if (!w) return Promise.resolve();
		clearTimeout(w.timer);
		waiting.delete(key);
		const seq = ++next;
		latest.set(key, seq);
		return send(key, w.value, seq);
	};
	return {
		schedule(key: string, value: T) {
			const w = waiting.get(key);
			if (w) clearTimeout(w.timer);
			waiting.set(key, { value, timer: setTimeout(() => void fire(key), idleMs) });
		},
		async flush() { await Promise.all([...waiting.keys()].map(fire)); },
		pending: (key: string) => waiting.has(key),
		isLatest: (key: string, seq: number) => latest.get(key) === seq && !waiting.has(key),
	};
}
