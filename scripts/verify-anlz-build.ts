// Booth-built analysis files have rekordbox's section layout and carry what
// they were given. scripts/cdj-validate.sh runs both external parsers on them.
import { readSections, readBeatGrid, readPath } from '../src/lib/server/cdj/anlz';
import { buildAnalysisFiles } from '../src/lib/server/cdj/anlzBuild';
import { waveforms } from '../src/lib/server/analysis/waveform';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const rate = 22050;
const samples = Float32Array.from({ length: rate * 20 }, (_, i) => 0.5 * Math.sin(i / 3) * (i % 11025 < 2000 ? 1 : 0.1));
const w = waveforms(samples, rate);
const beats = Array.from({ length: 40 }, (_, k) => ({ beatInBar: (k % 4) + 1, tempoCenti: 12000, timeMs: 250 + k * 500 }));
const vbr = new Uint8Array(1604).fill(7);
const { dat, ext } = buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats, waveforms: w, vbr });

const tags = (f: Uint8Array) => readSections(f).sections.map((s) => s.tag).join(',');
assert(tags(dat) === 'PPTH,PVBR,PQTZ,PWAV,PWV2,PCOB,PCOB', `DAT layout (${tags(dat)})`);
assert(tags(ext) === 'PPTH,PWV3,PCOB,PCOB,PCO2,PCO2,PWV5,PWV4', `EXT layout (${tags(ext)})`);
for (const [name, f] of [['DAT', dat], ['EXT', ext]] as const) {
	const v = new DataView(f.buffer, f.byteOffset, f.byteLength);
	assert(v.getUint32(8) === f.length, `${name} file length in header`);
	assert(Buffer.from(f.subarray(12, 28)).toString('hex') === '00000001000100000001000000000000', `${name} header matches rekordbox's`);
}
assert(readPath(readSections(dat).sections[0].bytes) === '/Contents/A/B/x.mp3', 'path round-trips');
assert(readBeatGrid(dat)!.beats.length === 40, 'beat grid round-trips');
const sec = (f: Uint8Array, tag: string) => readSections(f).sections.find((s) => s.tag === tag)!.bytes;
assert(Buffer.compare(Buffer.from(sec(dat, 'PVBR').subarray(16)), Buffer.from(vbr)) === 0, 'seek index carried');
assert(sec(dat, 'PWAV').length === 20 + 400 && sec(dat, 'PWV2').length === 20 + 100, 'previews sized as rekordbox writes them');
assert(sec(ext, 'PWV3').length === 24 + w.detail.length, 'PWV3 carries every detail entry');
assert(sec(ext, 'PWV5').length === 24 + w.colorDetail.length, 'PWV5 carries every colour entry');
assert(sec(ext, 'PWV4').length === 24 + 7200, 'PWV4 is 1200 columns of 6 bytes');
const pwv3 = new DataView(sec(ext, 'PWV3').buffer, sec(ext, 'PWV3').byteOffset);
assert(pwv3.getUint32(12) === 1 && pwv3.getUint32(16) === w.detail.length && pwv3.getUint32(20) === 0x960000, 'PWV3 header fields');
// A pulseless track has no beats: the grid section is empty, not missing.
const none = buildAnalysisFiles({ usbPath: '/Contents/x.mp3', beats: [], waveforms: w, vbr });
assert(readBeatGrid(none.dat)!.beats.length === 0, 'no beats gives an empty grid');
if (failures) process.exit(1);
