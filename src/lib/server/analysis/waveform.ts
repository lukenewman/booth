/**
 * Waveforms in the forms Pioneer players draw: the blue overview and scrolling
 * detail older players show, and the colour ones newer players show. Built from
 * the beat tracker's decode (mono, 22050 Hz), so a waveform costs one pass over
 * samples already in memory.
 *
 * Encodings from crate-digger's analysis notes: the blue forms are a byte per
 * column, `whiteness << 5 | height` (height 0–31, whiteness 0–7, whiter meaning
 * more treble); the tiny preview is height 0–15; colour detail is a big-endian
 * u16 of red, green and blue (3 bits each) then height (5 bits) and two unused
 * bits. The colour preview's six bytes per column are only partly documented.
 * The scales (how tall, how white, how saturated) are fitted to rekordbox's own
 * files by scripts/waveform-calibrate.ts; CALIBRATION holds the result.
 */

/** Detail entries per second: one per half-frame of 1/75 s, as players expect. */
export const WAVE_FPS = 150;

export interface Waveforms {
	/** PWAV body: 400 columns. */
	preview: Uint8Array;
	/** PWV2 body: 100 columns. */
	tiny: Uint8Array;
	/** PWV3 body: one byte per half-frame. */
	detail: Uint8Array;
	/** PWV4 body: 1200 columns of 6 bytes. */
	colorPreview: Uint8Array;
	/** PWV5 body: one big-endian u16 per half-frame. */
	colorDetail: Uint8Array;
}

export interface WaveCalibration {
	heightGain: number;
	heightExp: number;
	whiteGain: number;
	colorGain: number;
	/** Scale for each of the colour preview's six bytes. */
	previewBytes: number[];
}

export const CALIBRATION: WaveCalibration = {
	heightGain: 31,
	heightExp: 0.5,
	whiteGain: 7,
	colorGain: 7,
	previewBytes: [127, 127, 127, 127, 127, 127],
};

interface Bands {
	all: Float32Array;
	low: Float32Array;
	mid: Float32Array;
	high: Float32Array;
	n: number;
}

const onePole = (fc: number, rate: number) => 1 - Math.exp((-2 * Math.PI * fc) / rate);

/** RMS per half-frame of the whole signal and of three bands: below 200 Hz, 200 Hz–2 kHz, above 2 kHz. */
function bands(samples: Float32Array, rate: number): Bands {
	const hop = rate / WAVE_FPS;
	const n = Math.ceil(samples.length / hop);
	const all = new Float32Array(n), low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n);
	const a1 = onePole(200, rate), a2 = onePole(2000, rate);
	let l1 = 0, l2 = 0, s0 = 0, s1 = 0, s2 = 0, s3 = 0, count = 0, frame = 0, next = hop;
	const flush = () => {
		const k = Math.max(count, 1);
		all[frame] = Math.sqrt(s0 / k);
		low[frame] = Math.sqrt(s1 / k);
		mid[frame] = Math.sqrt(s2 / k);
		high[frame] = Math.sqrt(s3 / k);
		s0 = s1 = s2 = s3 = 0;
		count = 0;
		frame++;
	};
	for (let i = 0; i < samples.length; i++) {
		const x = samples[i];
		l1 += a1 * (x - l1);
		l2 += a2 * (x - l2);
		s0 += x * x;
		s1 += l1 * l1;
		s2 += (l2 - l1) ** 2;
		s3 += (x - l2) ** 2;
		count++;
		if (i + 1 >= next) {
			flush();
			next += hop;
		}
	}
	if (count > 0 && frame < n) flush();
	return { all, low, mid, high, n };
}

const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, Math.round(v)));

/** Splits n entries into `count` slices; every slice gets at least one entry while entries last. */
function slices(n: number, count: number): [number, number][] {
	return Array.from({ length: count }, (_, c) => {
		const from = Math.floor((c * n) / count);
		return [from, Math.min(n, Math.max(from + 1, Math.floor(((c + 1) * n) / count)))];
	});
}

export function waveforms(samples: Float32Array, rate: number, cal = CALIBRATION): Waveforms {
	const { all, low, mid, high, n } = bands(samples, rate);
	const height = Uint8Array.from(all, (v) => clamp(cal.heightGain * v ** cal.heightExp, 31));
	const white = Uint8Array.from({ length: n }, (_, i) => clamp((cal.whiteGain * high[i]) / (all[i] + 1e-9), 7));
	const blue = (i: number) => (height[i] === 0 ? 0 : (white[i] << 5) | height[i]);
	const detail = Uint8Array.from({ length: n }, (_, i) => blue(i));

	const colorDetail = new Uint8Array(2 * n);
	for (let i = 0; i < n; i++) {
		const peak = Math.max(low[i], mid[i], high[i], 1e-9);
		const c = (v: number) => clamp((cal.colorGain * v) / peak, 7);
		const word = height[i] === 0 ? 0 : (c(low[i]) << 13) | (c(mid[i]) << 10) | (c(high[i]) << 7) | (height[i] << 2);
		colorDetail[2 * i] = word >> 8;
		colorDetail[2 * i + 1] = word & 0xff;
	}

	const maxOf = (arr: ArrayLike<number>, [f, t]: [number, number]) => {
		let m = 0;
		for (let i = f; i < t; i++) m = Math.max(m, arr[i]);
		return m;
	};
	const avgWhite = ([f, t]: [number, number]) => {
		let s = 0;
		for (let i = f; i < t; i++) s += white[i];
		return t > f ? Math.round(s / (t - f)) : 0;
	};
	const preview = Uint8Array.from(slices(n, 400), (sl) => {
		const h = sl[0] < n ? maxOf(height, sl) : 0;
		return h === 0 ? 0 : (avgWhite(sl) << 5) | h;
	});
	const tiny = Uint8Array.from(slices(n, 100), (sl) => (sl[0] < n ? maxOf(height, sl) >> 1 : 0));

	const colorPreview = new Uint8Array(1200 * 6);
	const s = cal.previewBytes;
	slices(n, 1200).forEach((sl, c) => {
		if (sl[0] >= n) return;
		const w = avgWhite(sl) / 7;
		const lo = maxOf(low, sl), mi = maxOf(mid, sl), hi = maxOf(high, sl);
		const row = [w * s[0], w * s[1], (lo + mi / 2) * s[2], lo * s[3], mi * s[4], hi * s[5]];
		row.forEach((v, k) => (colorPreview[6 * c + k] = clamp(v, 255)));
	});

	return { preview, tiny, detail, colorPreview, colorDetail };
}

const ORDER = ['preview', 'tiny', 'detail', 'colorPreview', 'colorDetail'] as const;

/** One file holding all five bodies, each prefixed by its byte length. */
export function encodeWaveforms(w: Waveforms): Uint8Array {
	const out = new Uint8Array(ORDER.reduce((sum, k) => sum + 4 + w[k].length, 0));
	const v = new DataView(out.buffer);
	let at = 0;
	for (const k of ORDER) {
		v.setUint32(at, w[k].length);
		out.set(w[k], at + 4);
		at += 4 + w[k].length;
	}
	return out;
}

export function decodeWaveforms(b: Uint8Array): Waveforms {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const out = {} as Waveforms;
	let at = 0;
	for (const k of ORDER) {
		const len = v.getUint32(at);
		out[k] = b.slice(at + 4, at + 4 + len);
		at += 4 + len;
	}
	return out;
}
