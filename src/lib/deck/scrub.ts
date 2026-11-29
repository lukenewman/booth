/**
 * Hearing the track while dragging the deck's waveform, like moving a record by
 * hand: the audio between where the pointer was and where it is now plays over
 * the time the move took, so a slow drag sounds slow, a fast one fast, a
 * backwards one backwards, and holding still is silent. Plays from the deck's
 * decoded copy (22050 Hz mono) through Web Audio; the audio element isn't
 * involved, since seeking it on every move is a range request each time.
 */
import type { DecodedAudio } from './decoded';

/** Shortest move worth a grain; pointer events come faster than this. */
const MIN_GRAIN_S = 0.02;
/** A gap longer than this means the pointer stopped: start fresh rather than catch up. */
const MAX_GRAIN_S = 0.12;
/** Past this the scheduled audio is too far behind the pointer to feel attached. */
const MAX_AHEAD_S = 0.08;
const FADE_S = 0.004;

export class Scrubber {
	private ctx: AudioContext | null = null;
	private lastMs = 0;
	private lastWall = 0;
	private nextAt = 0;

	/** Call from the pointerdown, so the context is created inside a user gesture. */
	begin(ms: number) {
		this.ctx ??= new AudioContext();
		void this.ctx.resume();
		this.lastMs = ms;
		this.lastWall = performance.now() / 1000;
		this.nextAt = 0;
	}

	/** The playhead is now at `ms`; play the stretch since the last call, if there's audio to play it from. */
	move(ms: number, audio: DecodedAudio | null) {
		const ctx = this.ctx;
		const wall = performance.now() / 1000;
		const dt = wall - this.lastWall;
		if (!ctx || dt < MIN_GRAIN_S) return;
		const fromMs = this.lastMs;
		this.lastMs = ms;
		this.lastWall = wall;
		if (!audio || ms === fromMs) return;
		const dur = Math.min(dt, MAX_GRAIN_S);
		const a = Math.max(0, Math.round((Math.min(fromMs, ms) / 1000) * audio.rate));
		const b = Math.min(audio.samples.length, Math.round((Math.max(fromMs, ms) / 1000) * audio.rate));
		if (b - a < 2) return;
		const n = b - a;
		const buf = ctx.createBuffer(1, n, audio.rate);
		const out = buf.getChannelData(0);
		if (ms > fromMs) out.set(audio.samples.subarray(a, b));
		else for (let i = 0; i < n; i++) out[i] = audio.samples[b - 1 - i];
		const src = ctx.createBufferSource();
		src.buffer = buf;
		src.playbackRate.value = Math.min(16, Math.max(0.05, n / audio.rate / dur));
		const gain = ctx.createGain();
		src.connect(gain).connect(ctx.destination);
		// Back to back with the last grain while the drag keeps moving, so it sounds continuous.
		const now = ctx.currentTime;
		const at = this.nextAt > now && this.nextAt - now < MAX_AHEAD_S ? this.nextAt : now;
		gain.gain.setValueAtTime(0, at);
		gain.gain.linearRampToValueAtTime(1, at + FADE_S);
		gain.gain.setValueAtTime(1, at + dur - FADE_S);
		gain.gain.linearRampToValueAtTime(0, at + dur);
		src.start(at);
		src.stop(at + dur + 0.01);
		this.nextAt = at + dur;
	}

	end() {
		this.nextAt = 0;
	}
}
