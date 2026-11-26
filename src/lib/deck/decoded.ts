/**
 * The track's audio decoded in the browser, for zoom past the stored waveform's
 * 150 columns a second, so a grid line can sit on the front of a kick. Decoded at
 * 22050 Hz and mixed to mono; that's ample for drawing transients and halves the
 * memory of a full-rate decode.
 */
export interface DecodedAudio { rate: number; samples: Float32Array }

const RATE = 22050;
/**
 * Decoding holds the whole file in memory, briefly at its own rate and channels:
 * ~2.5 GB for a 2-hour mix, enough to crash the page. Past this, deep zoom stays
 * on the stored waveform.
 */
const MAX_DECODE_MS = 20 * 60_000;
export const canDecode = (durationMs: number | null | undefined) => !!durationMs && durationMs <= MAX_DECODE_MS;

export async function decodeForDeck(url: string, signal?: AbortSignal): Promise<DecodedAudio> {
	const bytes = await (await fetch(url, { signal })).arrayBuffer();
	const ctx = new OfflineAudioContext(1, 1, RATE);
	const buf = await ctx.decodeAudioData(bytes); // resampled to RATE, channels kept
	const out = new Float32Array(buf.length);
	for (let c = 0; c < buf.numberOfChannels; c++) {
		const ch = buf.getChannelData(c);
		for (let i = 0; i < ch.length; i++) out[i] += ch[i] / buf.numberOfChannels;
	}
	return { rate: RATE, samples: out };
}

export function envelope(a: DecodedAudio, startMs: number, endMs: number, widthPx: number) {
	const min = new Float32Array(widthPx);
	const max = new Float32Array(widthPx);
	const perPx = ((endMs - startMs) / 1000) * a.rate / widthPx;
	const s0 = (startMs / 1000) * a.rate;
	for (let x = 0; x < widthPx; x++) {
		const from = Math.max(0, Math.floor(s0 + x * perPx));
		const to = Math.min(a.samples.length, Math.max(from + 1, Math.floor(s0 + (x + 1) * perPx)));
		let lo = 0, hi = 0;
		for (let i = from; i < to; i++) {
			const v = a.samples[i];
			if (v < lo) lo = v;
			if (v > hi) hi = v;
		}
		min[x] = lo;
		max[x] = hi;
	}
	return { min, max };
}
