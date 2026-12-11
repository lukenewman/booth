/**
 * Booth's key detector (BOO-143): a port of `scripts/key/feat2.py` and the
 * scoring in `scripts/key/score.py`, written from the published harmonic
 * pitch-class profile method (Gómez 2006), not from any other detector's code.
 *
 * Spectral peaks per frame → 36 pitch-class bins (a third of a semitone each),
 * each peak also credited to the fundamentals it could be harmonic 2–4 of →
 * frames normalised and averaged, in two bands → folded to 12 at the strongest
 * tuning offset → correlated with the 24 rotations of a profile fitted to the
 * library under rekordbox's keys. Measurements and listening tests: docs/CONTEXT.md,
 * "Key detection".
 *
 * Runs on the analysis decode (mono, 22050 Hz). Plain FFT and loops: no model,
 * so it works on Intel Macs too.
 */
import { Fft } from './fft';
import { keyName, type MusicalKey } from '$lib/musicalKey';

/** The rate the detector was measured at; the analysis decode's rate. */
export const KEY_RATE = 22050;
/** Only the first ten minutes count, as in the measurements. */
const MAX_SECONDS = 600;

const N = 4096;
const HOP = 2048;
const BINS = 36;
const HARM = 4; // harmonics considered per peak
const DECAY = 0.6; // weight of the h-th harmonic: DECAY^(h-1)
const WIN = 4 / 3; // cosine window width in semitones
const MAX_PEAKS = 60;
const BANDS: readonly [number, number][] = [
	[100, 5000],
	[40, 3500],
];

/**
 * The fitted profile (`scripts/key/fitted_profile.json`): the mean tonic-aligned
 * pitch-class profile of 1,200 library tracks under rekordbox's keys, C first.
 */
const PROFILE = {
	maj: [0.30143841612003336, 0.1085424629790508, 0.18650679621290475, 0.09702310159005537, 0.2261229427673498, 0.1830090555524536, 0.11589656187254364, 0.23412680222207102, 0.09785915601469296, 0.17997600031770947, 0.1154685994903484, 0.15403010486078678],
	min: [0.30808811013544257, 0.12830935894948065, 0.1526010625068603, 0.19938467164378143, 0.1116633305742314, 0.20474350311398815, 0.10781940351015504, 0.23240531162625677, 0.15258157809153394, 0.10763259924357906, 0.17649816471023833, 0.11827290589445141],
};

export interface DetectedKey {
	/** In rekordbox's spelling: "Am", "F#", "Bbm". */
	key: string;
	/** Correlation of the track's profile with the winning key's, −1–1; around 0.9 is a clear key, under 0.6 a doubtful one. */
	confidence: number;
}

/** Python's modulo: never negative. */
const mod = (a: number, n: number) => ((a % n) + n) % n;

/**
 * The mean 36-bin pitch-class profile per band (C first), as feat2.py's
 * `h_wide` and `h_low`. Exposed for the port check against the Python.
 */
export function keyFeatures(samples: Float32Array): { wide: Float64Array; low: Float64Array } | null {
	const len = Math.min(samples.length, MAX_SECONDS * KEY_RATE);
	if (len < N) return null;
	const frames = Math.floor((len - N) / HOP) + 1;
	const win = new Float32Array(N);
	for (let n = 0; n < N; n++) win[n] = 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1)) + 0.08 * Math.cos((4 * Math.PI * n) / (N - 1));
	win[0] = 0; // numpy's blackman is exactly 0 at the ends (the formula gives −1e-17)
	win[N - 1] = 0;
	const fft = new Fft(N);
	const re = new Float64Array(N);
	const im = new Float64Array(N);
	const half = N / 2 + 1;
	const mag = new Float64Array(half);
	const db = new Float64Array(half);
	const binHz = KEY_RATE / N;
	const sums = BANDS.map(() => new Float64Array(BINS));
	const frame = new Float64Array(BINS);
	const pf: number[] = [];
	const pa: number[] = [];

	for (let t = 0; t < frames; t++) {
		const start = t * HOP;
		// float32 product, as numpy's float32 frames × float32 window
		for (let n = 0; n < N; n++) { re[n] = Math.fround(samples[start + n] * win[n]); im[n] = 0; }
		fft.transform(re, im);
		let mx = 0;
		let dbMax = -Infinity;
		for (let k = 0; k < half; k++) {
			const m = Math.hypot(re[k], im[k]);
			mag[k] = m;
			if (m > mx) mx = m;
			const d = 20 * Math.log10(m + 1e-12);
			db[k] = d;
			if (d > dbMax) dbMax = d;
		}
		if (mx < 1e-4) continue; // silence: counts as an empty frame

		// local maxima within 60 dB of the frame's top, parabolically interpolated in dB
		pf.length = 0;
		pa.length = 0;
		for (let k = 1; k < half - 1; k++) {
			if (!(mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && db[k] > dbMax - 60)) continue;
			const a = db[k - 1], b = db[k], c = db[k + 1];
			const d = (0.5 * (a - c)) / (a - 2 * b + c + 1e-12);
			pf.push((k + d) * binHz);
			pa.push(10 ** ((b - 0.25 * (a - c) * d) / 20));
		}
		if (pf.length === 0) continue;

		BANDS.forEach(([lo, hi], bi) => {
			let idx: number[] = [];
			for (let i = 0; i < pf.length; i++) if (pf[i] >= lo && pf[i] <= hi) idx.push(i);
			if (idx.length > MAX_PEAKS) idx = idx.sort((x, y) => pa[y] - pa[x]).slice(0, MAX_PEAKS);
			frame.fill(0);
			for (const i of idx) {
				for (let h = 1; h <= HARM; h++) {
					const f0 = pf[i] / h;
					if (f0 < 30) continue;
					const pos = mod(12 * Math.log2(f0 / 440) * 3, BINS); // continuous bin, A = 0
					const w = pa[i] ** 2 * DECAY ** (h - 1);
					for (let k = 0; k < BINS; k++) {
						const dist = Math.abs(mod(pos - k + BINS / 2, BINS) - BINS / 2) / 3; // semitones
						if (dist < WIN / 2) frame[k] += w * Math.cos((Math.PI * dist) / WIN) ** 2;
					}
				}
			}
			let fmx = 0;
			for (let k = 0; k < BINS; k++) if (frame[k] > fmx) fmx = frame[k];
			if (fmx > 0) for (let k = 0; k < BINS; k++) sums[bi][k] += frame[k] / fmx;
		});
	}

	// mean over frames, rotated so bin 0 is C (A is bin 0 above; C is 9 bins up)
	const [wide, low] = sums.map((s) => {
		const out = new Float64Array(BINS);
		for (let k = 0; k < BINS; k++) out[k] = s[(k + 9) % BINS] / frames;
		return out;
	});
	return { wide, low };
}

/** 36 bins → 12, centred on the third of a semitone that carries the most energy (the tuning). */
export function chroma12(c36: ArrayLike<number>): Float64Array {
	const col = [0, 0, 0];
	for (let k = 0; k < BINS; k++) col[k % 3] += c36[k];
	let off = 0;
	if (col[1] > col[off]) off = 1;
	if (col[2] > col[off]) off = 2;
	const shift = [0, 1, -1][off]; // bin 2 is a third of a semitone flat of the next note
	const v = new Float64Array(12);
	let sum = 0;
	for (let i = 0; i < 12; i++) {
		const idx = mod(i * 3 + shift, BINS);
		v[i] = c36[idx] + 0.5 * (c36[mod(idx - 1, BINS)] + c36[mod(idx + 1, BINS)]);
		sum += v[i];
	}
	for (let i = 0; i < 12; i++) v[i] /= sum;
	return v;
}

function correlation(x: ArrayLike<number>, y: ArrayLike<number>): number {
	let mx = 0, my = 0;
	for (let i = 0; i < 12; i++) { mx += x[i]; my += y[i]; }
	mx /= 12; my /= 12;
	let sxy = 0, sxx = 0, syy = 0;
	for (let i = 0; i < 12; i++) {
		const a = x[i] - mx, b = y[i] - my;
		sxy += a * b; sxx += a * a; syy += b * b;
	}
	return sxy / Math.sqrt(sxx * syy);
}

/** The best of the 24 keys for a 12-bin profile, major tried first, as score.py's `detect`. */
export function detectKey(v: ArrayLike<number>): { key: MusicalKey; r: number } | null {
	let best = -2;
	let bk: MusicalKey | null = null;
	const rolled = new Float64Array(12);
	for (const mode of ['maj', 'min'] as const) {
		const p = PROFILE[mode];
		for (let t = 0; t < 12; t++) {
			for (let i = 0; i < 12; i++) rolled[i] = p[mod(i - t, 12)];
			const r = correlation(v, rolled);
			if (r > best) { best = r; bk = { pc: t, mode }; }
		}
	}
	return bk ? { key: bk, r: best } : null;
}

/** Booth's key for decoded audio at KEY_RATE; null when there's too little to go on. */
export function analyzeKey(samples: Float32Array): DetectedKey | null {
	const f = keyFeatures(samples);
	if (!f) return null;
	const a = chroma12(f.low), b = chroma12(f.wide);
	const v = new Float64Array(12);
	for (let i = 0; i < 12; i++) v[i] = a[i] + b[i];
	if (!v.every(Number.isFinite)) return null; // silence all the way through
	const hit = detectKey(v);
	if (!hit || !Number.isFinite(hit.r)) return null;
	return { key: keyName(hit.key), confidence: Math.round(hit.r * 1000) / 1000 };
}
