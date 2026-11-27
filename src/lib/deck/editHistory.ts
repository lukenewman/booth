/** Undo steps and debounced saves for the deck's grid edits. Plain TS so Bun can test it. */
import type { GridEditKind, GridSpec } from './types';

/** `trackId` rides along with a save so a flush after switching track still names the right track. */
export interface EditState { spec: GridSpec | null; kind: GridEditKind | null; trackId?: string }

export function history(limit = 20) {
	let steps: EditState[] = [];
	return {
		push(s: EditState) { steps = [...steps, s].slice(-limit); },
		pop() { return steps.pop(); },
		clear() { steps = []; },
		get size() { return steps.length; },
	};
}

/** Debounced saves, latest state per file; `flush()` sends what's pending now. */
export function saver(send: (fileId: string, s: EditState) => Promise<void>, idleMs = 400) {
	const waiting = new Map<string, { s: EditState; timer: ReturnType<typeof setTimeout> }>();
	const fire = (fileId: string) => {
		const w = waiting.get(fileId);
		if (!w) return Promise.resolve();
		clearTimeout(w.timer);
		waiting.delete(fileId);
		return send(fileId, w.s);
	};
	return {
		schedule(fileId: string, s: EditState) {
			const w = waiting.get(fileId);
			if (w) clearTimeout(w.timer);
			waiting.set(fileId, { s, timer: setTimeout(() => void fire(fileId), idleMs) });
		},
		async flush() { await Promise.all([...waiting.keys()].map(fire)); },
		pending: (fileId: string) => waiting.has(fileId),
	};
}
