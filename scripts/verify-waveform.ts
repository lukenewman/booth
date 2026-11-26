// Shape and encoding of Booth's waveforms on synthetic audio. How close they
// look to rekordbox's is scripts/waveform-calibrate.ts's job, not this.
import { waveforms, encodeWaveforms, decodeWaveforms, WAVE_FPS } from '../src/lib/server/analysis/waveform';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const rate = 22050;
const tone = (hz: number, s: number, amp: number) =>
	Float32Array.from({ length: Math.round(rate * s) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
const concat = (...xs: Float32Array[]) => {
	const o = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
	let at = 0;
	for (const x of xs) { o.set(x, at); at += x.length; }
	return o;
};

// 10 s: 5 s quieter bass, then 5 s loud treble.
const w = waveforms(concat(tone(60, 5, 0.5), tone(6000, 5, 0.9)), rate);
assert(w.preview.length === 400 && w.tiny.length === 100, 'preview 400 columns, tiny 100');
assert(w.detail.length === 10 * WAVE_FPS, 'detail is 150 entries a second');
assert(w.colorDetail.length === 2 * w.detail.length, 'colour detail is two bytes per entry');
assert(w.colorPreview.length === 1200 * 6, 'colour preview is 1200 columns of 6 bytes');
const h = (b: number) => b & 31, white = (b: number) => b >> 5;
assert(h(w.detail[1200]) > h(w.detail[300]), 'louder half is taller');
assert(white(w.detail[1200]) > white(w.detail[300]), 'treble half is whiter');
const word = (i: number) => (w.colorDetail[2 * i] << 8) | w.colorDetail[2 * i + 1];
const red = (i: number) => word(i) >> 13, blue = (i: number) => (word(i) >> 7) & 7;
assert(red(300) > blue(300) && blue(1200) > red(1200), 'bass reads red, treble reads blue');
assert(w.tiny.every((b) => b <= 15), 'tiny preview uses 4 bits');
// Silence and a 0.2 s blip don't crash and give flat, short output.
const silent = waveforms(new Float32Array(rate * 3), rate);
assert(silent.detail.every((b) => b === 0), 'silence is flat');
const blip = waveforms(tone(440, 0.2, 0.5), rate);
assert(blip.detail.length === 30 && blip.preview.length === 400, 'a 0.2 s file still gets a full preview');
const empty = waveforms(new Float32Array(0), rate);
assert(empty.detail.length === 0 && empty.preview.length === 400, 'an empty decode gives empty detail, blank preview');
const round = decodeWaveforms(encodeWaveforms(w));
assert(Buffer.compare(Buffer.from(round.colorDetail), Buffer.from(w.colorDetail)) === 0, 'encode/decode round-trips');
assert(Buffer.compare(Buffer.from(round.preview), Buffer.from(w.preview)) === 0, 'preview round-trips');

if (failures) process.exit(1);
