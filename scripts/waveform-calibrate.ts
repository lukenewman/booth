/**
 * Fits Booth's waveform scales to rekordbox's own analysis files, and works out
 * rekordbox's MP3 seek index (PVBR), on library files rekordbox has analysed.
 *
 *   bun scripts/waveform-calibrate.ts <db copy> [--n 40] [--png DIR]
 *
 * Reads the database copy read-only and rekordbox's local analysis store; writes
 * nothing but the optional PNGs. Prints correlations, fitted constants, and how
 * well each seek-index formula matches.
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { indexLocalAnalysis, readSections, type LocalAnalysis } from '../src/lib/server/cdj/anlz';
import { mp3Frames } from '../src/lib/server/cdj/mp3';
import { BEAT_RATE } from '../src/lib/server/analysis/beats';
import { decodeWhole } from '../src/lib/server/analysis/decode';
import { rekordboxShiftMs } from '../src/lib/server/analysis/grid';
import { waveBands, waveforms, CALIBRATION, type Bands } from '../src/lib/server/analysis/waveform';

const arg = (name: string) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : undefined;
};
const dbPath = process.argv[2];
const N = Number(arg('n') ?? 40);
const pngDir = arg('png');
if (!dbPath || !existsSync(dbPath)) {
	console.error('usage: bun scripts/waveform-calibrate.ts <db copy> [--n 40] [--png DIR]');
	process.exit(1);
}

// A copy, so not opened read-only: a WAL database can't be opened read-only without its -shm file.
const db = new Database(dbPath);
const rows = db
	.query(
		`SELECT t.id, t.duration_ms, mk.key_value AS path FROM track t
		   JOIN match_key mk ON mk.entity_kind = 'track' AND mk.entity_id = t.id AND mk.key_type = 'file_path'
		  WHERE t.duration_ms > 60000 ORDER BY t.id`
	)
	.all() as { id: string; duration_ms: number; path: string }[];

console.log('indexing rekordbox analysis…');
const local = indexLocalAnalysis();
function findAnalysis(path: string, durationMs: number): LocalAnalysis | null {
	const fits = (local.get(basename(path).normalize('NFC')) ?? []).filter((c) => {
		const last = c.grid?.beats.at(-1)?.timeMs;
		return last !== undefined && last <= durationMs && last > durationMs - 20_000;
	});
	return fits.length === 1 ? fits[0] : null;
}

// Half MP3, half M4A, spread through the library.
const picked: { path: string; durationMs: number; rb: LocalAnalysis }[] = [];
for (const ext of ['.mp3', '.m4a']) {
	const pool = rows.filter((r) => r.path.toLowerCase().endsWith(ext) && existsSync(r.path));
	const step = Math.max(1, Math.floor(pool.length / (N * 3)));
	for (let i = 0; i < pool.length && picked.filter((p) => p.path.toLowerCase().endsWith(ext)).length < N / 2; i += step) {
		const rb = findAnalysis(pool[i].path, pool[i].duration_ms);
		if (rb) picked.push({ path: pool[i].path, durationMs: pool[i].duration_ms, rb });
	}
}
console.log(`picked ${picked.length} tracks`);

const body = (file: Uint8Array, tag: string) => {
	const s = readSections(file).sections.find((x) => x.tag === tag);
	if (!s) return null;
	const v = new DataView(s.bytes.buffer, s.bytes.byteOffset, s.bytes.byteLength);
	return s.bytes.subarray(v.getUint32(4));
};
const corr = (a: number[], b: number[]) => {
	const n = a.length;
	if (n < 3) return NaN;
	const ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
	let sab = 0, saa = 0, sbb = 0;
	for (let i = 0; i < n; i++) {
		sab += (a[i] - ma) * (b[i] - mb);
		saa += (a[i] - ma) ** 2;
		sbb += (b[i] - mb) ** 2;
	}
	return sab / Math.sqrt(saa * sbb);
};
const lo = (xs: number[]) => xs.reduce((m, x) => Math.min(m, x), Infinity);
const hi = (xs: number[]) => xs.reduce((m, x) => Math.max(m, x), -Infinity);
const median = (xs: number[]) => {
	const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
	return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
/** Least-squares gain through the origin. */
const gain = (x: number[], y: number[]) => y.reduce((s, yi, i) => s + yi * x[i], 0) / x.reduce((s, xi) => s + xi * xi, 0);

interface Sample { bands: Bands; d: number; pwv3: Uint8Array; pwv5: Uint8Array; pwv4: Uint8Array; pwav: Uint8Array; path: string }
const samples: Sample[] = [];
const vbr: { path: string; theirs: Uint8Array }[] = [];
const m4aVbr: string[] = [];

for (const p of picked) {
	const dat = readFileSync(join(p.rb.dir, 'ANLZ0000.DAT'));
	const extPath = join(p.rb.dir, 'ANLZ0000.EXT');
	if (!existsSync(extPath)) continue;
	const ext = readFileSync(extPath);
	const pwv3 = body(ext, 'PWV3'), pwv5 = body(ext, 'PWV5'), pwv4 = body(ext, 'PWV4'), pwav = body(dat, 'PWAV');
	if (!pwv3 || !pwv5 || !pwv4 || !pwav) continue;
	const pvbr = readSections(dat).sections.find((s) => s.tag === 'PVBR');
	if (p.path.toLowerCase().endsWith('.mp3')) {
		if (pvbr) vbr.push({ path: p.path, theirs: pvbr.bytes.subarray(16) });
	} else {
		const b = pvbr?.bytes.subarray(16);
		m4aVbr.push(!b ? 'absent' : b.every((x) => x === 0) ? `all zero (${b.length} bytes)` : `non-zero (${b.length} bytes)`);
	}
	let decoded: Float32Array;
	try {
		decoded = await decodeWhole(p.path, BEAT_RATE);
	} catch {
		continue;
	}
	const d = Math.round((rekordboxShiftMs(p.path) * 150) / 1000);
	samples.push({ bands: waveBands(decoded, BEAT_RATE), d, pwv3, pwv5, pwv4, pwav, path: p.path });
	process.stdout.write('.');
}
console.log(`\ndecoded ${samples.length}`);

// Pairs of (booth entry i, rekordbox entry i + d), over every sample.
function pairs<T>(f: (s: Sample, i: number, j: number) => T | null): T[][] {
	return samples.map((s) => {
		const out: T[] = [];
		for (let i = 0; i < s.bands.n; i++) {
			const j = i + s.d;
			if (j < 0 || j >= s.pwv3.length) continue;
			const v = f(s, i, j);
			if (v !== null) out.push(v);
		}
		return out;
	});
}

// --- Height: rekordbox's PWV3 low 5 bits against gain · rms^exp.
let bestH = { exp: 0, gain: 0, err: Infinity, env: 'rms' as 'rms' | 'peak' };
for (const env of ['rms', 'peak'] as const) {
	const hp = pairs((s, i, j) => ((s.pwv3[j] & 31) > 0 && (s.pwv3[j] & 31) < 31 ? [env === 'rms' ? s.bands.all[i] : s.bands.peak[i], s.pwv3[j] & 31] : null)).flat();
	for (let exp = 0.3; exp <= 4.0001; exp += 0.05) {
		const x = hp.map(([a]) => a ** exp), y = hp.map(([, h]) => h);
		const g = gain(x, y);
		const err = x.reduce((s, xi, k) => s + Math.abs(g * xi - y[k]), 0) / x.length;
		if (err < bestH.err) bestH = { exp, gain: g, err, env };
	}
	console.log(`height (${env}): best so far ${bestH.env} exp ${bestH.exp.toFixed(2)} gain ${bestH.gain.toFixed(2)} mean abs error ${bestH.err.toFixed(2)}`);
}

// --- Whiteness: PWV3 high 3 bits against high/all.
const wp = pairs((s, i, j) => ((s.pwv3[j] & 31) > 2 ? [s.bands.high[i] / (s.bands.all[i] + 1e-9), s.pwv3[j] >> 5] : null)).flat();
const whiteGain = gain(wp.map(([r]) => r), wp.map(([, w]) => w));
console.log(`whiteness: gain ${whiteGain.toFixed(2)}, rekordbox range ${lo(wp.map((p) => p[1]))}–${hi(wp.map((p) => p[1]))}`);

// --- Colour detail: PWV5 channels against each band / peak.
const word = (b: Uint8Array, j: number) => (b[2 * j] << 8) | b[2 * j + 1];
const cp = pairs((s, i, j) => {
	if (2 * j + 1 >= s.pwv5.length) return null;
	const w = word(s.pwv5, j);
	if (((w >> 2) & 31) < 3) return null;
	const peak = Math.max(s.bands.low[i], s.bands.mid[i], s.bands.high[i], 1e-9);
	return { r: w >> 13, g: (w >> 10) & 7, b: (w >> 7) & 7, h5: (w >> 2) & 31, h3: s.pwv3[j] & 31, lo: s.bands.low[i] / peak, mi: s.bands.mid[i] / peak, hi: s.bands.high[i] / peak };
}).flat();
for (const ch of ['r', 'g', 'b'] as const) {
	const y = cp.map((p) => p[ch]);
	const line = (['lo', 'mi', 'hi'] as const).map((k) => `${k} ${corr(cp.map((p) => p[k]), y).toFixed(2)}`).join('  ');
	console.log(`colour ${ch}: range ${lo(y)}–${hi(y)}, corr with ${line}`);
}
let bestC = { k: 1, gain: 0, err: Infinity };
for (let k = 0.5; k <= 6.0001; k += 0.25) {
	const x = [...cp.map((p) => p.lo ** k), ...cp.map((p) => p.mi ** k), ...cp.map((p) => p.hi ** k)];
	const y = [...cp.map((p) => p.r), ...cp.map((p) => p.g), ...cp.map((p) => p.b)];
	const g = gain(x, y);
	const err = x.reduce((s, xi, i) => s + Math.abs(Math.min(7, Math.round(g * xi)) - y[i]), 0) / x.length;
	if (err < bestC.err) bestC = { k, gain: g, err };
}
console.log(`colour: exponent ${bestC.k} gain ${bestC.gain.toFixed(2)} mean abs error ${bestC.err.toFixed(2)}`);
const colorGain = gain([...cp.map((p) => p.lo), ...cp.map((p) => p.mi), ...cp.map((p) => p.hi)], [...cp.map((p) => p.r), ...cp.map((p) => p.g), ...cp.map((p) => p.b)]);
console.log(`colour gain ${colorGain.toFixed(2)}; PWV5 height vs PWV3 height corr ${corr(cp.map((p) => p.h5), cp.map((p) => p.h3)).toFixed(3)}, ratio ${gain(cp.map((p) => p.h3), cp.map((p) => p.h5)).toFixed(2)}`);

// --- Colour preview: each of rekordbox's six bytes against Booth's column envelopes.
const env: Record<string, number[]> = { white: [], lo: [], mi: [], hi: [], all: [], loMi: [] };
const rbBytes: number[][] = [[], [], [], [], [], []];
for (const s of samples) {
	const n = s.bands.n;
	for (let c = 0; c < 1200; c++) {
		const f = Math.floor((c * n) / 1200), t = Math.min(n, Math.max(f + 1, Math.floor(((c + 1) * n) / 1200)));
		if (f >= n) break;
		const mx = (a: Float32Array) => { let m = 0; for (let i = f; i < t; i++) m = Math.max(m, a[i]); return m; };
		let wsum = 0;
		for (let i = f; i < t; i++) wsum += s.bands.high[i] / (s.bands.all[i] + 1e-9);
		env.white.push(wsum / (t - f)); env.lo.push(mx(s.bands.low)); env.mi.push(mx(s.bands.mid)); env.hi.push(mx(s.bands.high)); env.all.push(mx(s.bands.all)); env.loMi.push(mx(s.bands.low) + mx(s.bands.mid) / 2);
		for (let k = 0; k < 6; k++) rbBytes[k].push(s.pwv4[6 * c + k]);
	}
}
const previewBytes: number[] = [];
const previewSource: string[] = [];
for (let k = 0; k < 6; k++) {
	const y = rbBytes[k];
	const cs = Object.entries(env).map(([name, x]) => [name, corr(x, y)] as const).sort((a, b) => b[1] - a[1]);
	console.log(`PWV4 byte ${k}: range ${lo(y)}–${hi(y)}, best ${cs.slice(0, 3).map(([n, c]) => `${n} ${c.toFixed(2)}`).join(', ')}`);
	previewSource.push(cs[0][0]);
	previewBytes.push(gain(env[cs[0][0]], y));
}

// --- Overview (PWAV): fit its own envelope per 400-column slice.
const pwavFit: Record<string, { exp: number; gain: number; corr: number }> = {};
for (const env of ['colRms', 'colMeanPeak', 'colMaxRms'] as const) {
	let best = { exp: 0, gain: 0, corr: -1 };
	for (let exp = 0.3; exp <= 4.0001; exp += 0.1) {
		const cs: number[] = [], xs: number[] = [], ys: number[] = [];
		for (const s of samples) {
			const n = s.bands.n;
			const x = Array.from({ length: 400 }, (_, c) => {
				const f = Math.floor((c * n) / 400), t = Math.min(n, Math.max(f + 1, Math.floor(((c + 1) * n) / 400)));
				let acc = 0, mx = 0;
				for (let i = f; i < t; i++) { acc += env === 'colMeanPeak' ? s.bands.peak[i] : s.bands.all[i] ** 2; mx = Math.max(mx, s.bands.all[i]); }
				const v = env === 'colRms' ? Math.sqrt(acc / Math.max(1, t - f)) : env === 'colMeanPeak' ? acc / Math.max(1, t - f) : mx;
				return v ** exp;
			});
			const y = Array.from(s.pwav, (b) => b & 31);
			cs.push(corr(x, y)); xs.push(...x); ys.push(...y);
		}
		const c = median(cs);
		if (c > best.corr) best = { exp, gain: gain(xs, ys), corr: c };
	}
	pwavFit[env] = best;
	console.log(`PWAV ${env}: exp ${best.exp.toFixed(1)} gain ${best.gain.toFixed(2)} median corr ${best.corr.toFixed(3)}`);
}

// --- Per-track correlations with the fitted constants.
const fitted = { heightEnvelope: bestH.env, heightGain: bestH.gain, heightExp: bestH.exp, whiteGain, colorGain, previewBytes };
const pwavPairs: number[][] = [];
const perTrack = { pwavMean: [] as number[], pwv3h: [] as number[], pwav: [] as number[], pwv5h: [] as number[], white: [] as number[] };
for (const s of samples) {
	const decodedLen = s.bands.n;
	const height = Array.from(bestH.env === 'rms' ? s.bands.all : s.bands.peak, (v) => Math.min(31, Math.round(fitted.heightGain * v ** fitted.heightExp)));
	const a: number[] = [], b: number[] = [], w1: number[] = [], w2: number[] = [], h5: number[] = [];
	for (let i = 0; i < decodedLen; i++) {
		const j = i + s.d;
		if (j < 0 || j >= s.pwv3.length) continue;
		a.push(height[i]); b.push(s.pwv3[j] & 31); h5.push((word(s.pwv5, j) >> 2) & 31);
		if ((s.pwv3[j] & 31) > 2) { w1.push(s.bands.high[i] / (s.bands.all[i] + 1e-9)); w2.push(s.pwv3[j] >> 5); }
	}
	perTrack.pwv3h.push(corr(a, b));
	perTrack.pwv5h.push(corr(a, h5));
	perTrack.white.push(corr(w1, w2));
	const cols = Array.from({ length: 400 }, (_, c) => {
		const f = Math.floor((c * decodedLen) / 400), t = Math.max(f + 1, Math.floor(((c + 1) * decodedLen) / 400));
		return hi(height.slice(f, Math.min(t, decodedLen)), 0);
	});
	perTrack.pwav.push(corr(cols, Array.from(s.pwav, (x) => x & 31)));
	const colsMean = Array.from({ length: 400 }, (_, c) => {
		const f = Math.floor((c * decodedLen) / 400), t = Math.max(f + 1, Math.floor(((c + 1) * decodedLen) / 400));
		const sl = height.slice(f, Math.min(t, decodedLen));
		return sl.reduce((a, b) => a + b, 0) / Math.max(1, sl.length);
	});
	perTrack.pwavMean.push(corr(colsMean, Array.from(s.pwav, (x) => x & 31)));
	pwavPairs.push(...colsMean.map((m, c) => [m, s.pwav[c] & 31, cols[c]]));
	if (perTrack.pwav.length <= 2) console.log('PWAV sample: theirs', Array.from(s.pwav.slice(100, 112), (x) => x & 31).join(','), 'max', cols.slice(100, 112).join(','), 'mean', colsMean.slice(100, 112).map((x) => x.toFixed(0)).join(','));
}
console.log(`PWAV from column mean: median corr ${median(perTrack.pwavMean).toFixed(3)}, gain ${gain(pwavPairs.map((p) => p[0]), pwavPairs.map((p) => p[1])).toFixed(3)}; from column max: gain ${gain(pwavPairs.map((p) => p[2]), pwavPairs.map((p) => p[1])).toFixed(3)}`);
console.log(`median correlation — PWV3 height ${median(perTrack.pwv3h).toFixed(3)}, PWAV ${median(perTrack.pwav).toFixed(3)}, PWV5 height ${median(perTrack.pwv5h).toFixed(3)}, whiteness ${median(perTrack.white).toFixed(3)}`);
console.log(`PWV4 byte sources: ${previewSource.join(', ')}`);
console.log('\nexport const CALIBRATION: WaveCalibration = ' + JSON.stringify({ ...fitted, heightGain: +fitted.heightGain.toFixed(3), whiteGain: +whiteGain.toFixed(3), colorGain: +colorGain.toFixed(3), heightExp: +bestH.exp.toFixed(2), previewBytes: previewBytes.map((x) => +x.toFixed(3)) }) + ';');

// --- MP3 seek index.
console.log(`\nM4A PVBR: ${[...new Set(m4aVbr)].join('; ') || 'none sampled'}`);
const formulas: Record<string, (o: number[], a: number, i: number) => number> = {
	'offsets[floor(i·N/400)]': (o, _a, i) => o[Math.floor((i * o.length) / 400)],
	'offsets[floor(i·N/400)] + id3': (o, a, i) => o[Math.floor((i * o.length) / 400)] + a,
	'offsets[round(i·N/400)] + id3': (o, a, i) => o[Math.min(o.length - 1, Math.round((i * o.length) / 400))] + a,
	'offsets[floor((i+1)·N/400)] + id3': (o, a, i) => o[Math.min(o.length - 1, Math.floor(((i + 1) * o.length) / 400))] + a,
	'offsets[floor((i+1)·N/401)] + id3': (o, a, i) => o[Math.min(o.length - 1, Math.floor(((i + 1) * o.length) / 401))] + a,
};
const score: Record<string, number[]> = Object.fromEntries(Object.keys(formulas).map((k) => [k, []]));
const leading = new Set<string>();
for (const { path, theirs } of vbr) {
	const frames = mp3Frames(path);
	if (!frames) continue;
	const raw = readFileSync(path);
	const id3 = raw.subarray(0, 3).toString('latin1') === 'ID3' ? 10 + ((raw[6] << 21) | (raw[7] << 14) | (raw[8] << 7) | raw[9]) + (raw[5] & 0x10 ? 10 : 0) : 0;
	const v = new DataView(theirs.buffer, theirs.byteOffset, theirs.byteLength);
	leading.add(v.getUint32(0).toString(16));
	const entries = Array.from({ length: Math.min(400, (theirs.length - 4) / 4) }, (_, i) => v.getUint32(4 + 4 * i));
	for (const [name, f] of Object.entries(formulas)) score[name].push(entries.filter((e, i) => e === f(frames.offsets, id3, i)).length / entries.length);
	if (vbr.indexOf(vbr.find((x) => x.path === path)!) < 2) console.log(`  ${basename(path)}: N=${frames.offsets.length} id3=${id3} theirs[0..5]=${entries.slice(0, 6).join(',')} ours[0..5]=${frames.offsets.slice(0, 6).join(',')}  last=${entries.at(-1)}`);
}
console.log(`PVBR leading field values: ${[...leading].join(', ')}`);
for (const [name, s] of Object.entries(score)) console.log(`  ${name}: median exact match ${(median(s) * 100).toFixed(1)}% over ${s.length} files`);
console.log('MP3 files for verify-vbr:', vbr.slice(0, 10).map((x) => JSON.stringify(x.path)).join(' '));

// --- Pictures: rekordbox's colour detail above Booth's, 30 s from 60 s in.
if (pngDir) {
	mkdirSync(pngDir, { recursive: true });
	for (const s of samples.slice(0, 6)) {
		const ours = waveforms(new Float32Array(0), BEAT_RATE); // placeholder for shape only
		void ours;
		const boothW = (() => {
			const cal = { ...CALIBRATION, ...fitted };
			const height = Array.from(bestH.env === 'rms' ? s.bands.all : s.bands.peak, (v) => Math.min(31, Math.round(cal.heightGain * v ** cal.heightExp)));
			return (i: number) => {
				const peak = Math.max(s.bands.low[i], s.bands.mid[i], s.bands.high[i], 1e-9);
				const c = (v: number) => Math.min(7, Math.round(bestC.gain * (v / peak) ** bestC.k));
				return { r: c(s.bands.low[i]), g: c(s.bands.mid[i]), b: c(s.bands.high[i]), h: height[i] };
			};
		})();
		const W = 1500, H = 64;
		const img = new Uint8Array(W * 2 * H * 3);
		const draw = (row: number, px: (x: number) => { r: number; g: number; b: number; h: number }) => {
			for (let x = 0; x < W; x++) {
				const { r, g, b, h } = px(x);
				for (let y = 0; y < h * 2 && y < H; y++) {
					const at = ((row * H + (H - 1 - y)) * W + x) * 3;
					img[at] = r * 36; img[at + 1] = g * 36; img[at + 2] = b * 36;
				}
			}
		};
		const start = 60 * 150;
		draw(0, (x) => { const w = word(s.pwv5, start + x + s.d); return { r: w >> 13, g: (w >> 10) & 7, b: (w >> 7) & 7, h: (w >> 2) & 31 }; });
		draw(1, (x) => (start + x < s.bands.n ? boothW(start + x) : { r: 0, g: 0, b: 0, h: 0 }));
		const name = basename(s.path).replace(/[^a-z0-9]+/gi, '_');
		const ppm = join(pngDir, `${name}.ppm`);
		writeFileSync(ppm, Buffer.concat([Buffer.from(`P6 ${W} ${H * 2} 255\n`), Buffer.from(img)]));
		Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-i', ppm, join(pngDir, `${name}.png`)]);
	}
	console.log(`pictures in ${pngDir}`);
}
