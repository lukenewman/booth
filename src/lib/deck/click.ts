// Hear a grid as a click while the track plays: a short tick on every beat, higher on bar lines.
import type { DeckGrid } from './types';
import { beatsIn } from './geometry';

export const TICK_MS = 25;
export const LOOKAHEAD_MS = 100;
/** A reading further than this from the last one is a seek, not playback. */
export const JUMP_MS = 150;
export const BAR_HZ = 1500;
export const BEAT_HZ = 1000;

export interface ClickState {
	grid: DeckGrid | null;
	/** Track time of the latest reading; null before the first or after a pause. */
	timeMs: number | null;
	/** Track time of the last beat handed out; none doubles. */
	lastBeatMs: number;
}

export const freshClick = (): ClickState => ({ grid: null, timeMs: null, lastBeatMs: -Infinity });

export interface ClickBeat { ms: number; hz: number }

/** One tick's decision: which beats to schedule now (track time), and the state for the next tick. */
export function planClick(
	state: ClickState,
	grid: DeckGrid | null,
	timeMs: number,
	playing: boolean,
): { state: ClickState; beats: ClickBeat[] } {
	if (!playing || !grid) return { state: { grid, timeMs: null, lastBeatMs: -Infinity }, beats: [] };
	const reset = state.grid !== grid || state.timeMs === null || Math.abs(timeMs - state.timeMs) > JUMP_MS;
	const lastBeatMs = reset ? -Infinity : state.lastBeatMs;
	const beats = beatsIn(grid, timeMs, timeMs + LOOKAHEAD_MS)
		.filter((b) => b.ms > lastBeatMs)
		.map((b) => ({ ms: b.ms, hz: b.bar ? BAR_HZ : BEAT_HZ }));
	return { state: { grid, timeMs, lastBeatMs: beats.length ? beats[beats.length - 1].ms : lastBeatMs }, beats };
}

let ctx: AudioContext | null = null;

function tick(ctx: AudioContext, at: number, hz: number) {
	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.frequency.value = hz;
	gain.gain.setValueAtTime(0.5, at);
	gain.gain.exponentialRampToValueAtTime(0.001, at + 0.001);
	osc.connect(gain).connect(ctx.destination);
	osc.start(at);
	osc.stop(at + 0.005);
}

/** Start clicking along with the grid `getGrid` returns; returns stop. */
export function startClick(getGrid: () => DeckGrid | null, getTimeMs: () => number, isPlaying: () => boolean): () => void {
	ctx ??= new AudioContext();
	const c = ctx;
	void c.resume();
	let state = freshClick();
	const id = setInterval(() => {
		const timeMs = getTimeMs();
		const plan = planClick(state, getGrid(), timeMs, isPlaying());
		state = plan.state;
		for (const b of plan.beats) tick(c, c.currentTime + Math.max(0, (b.ms - timeMs) / 1000), b.hz);
	}, TICK_MS);
	return () => clearInterval(id);
}
