// Reading a Booth stick's analysis files back (BOO-212): one comparable set of
// cues and grid per track, order ignored, duplicates counted, the player's nudge
// kept; missing, half-written and one-sided files told apart from "no cues".
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readSections } from '../src/lib/server/cdj/anlz';
import { buildAnalysisFiles } from '../src/lib/server/cdj/anlzBuild';
import { withCues, type Cue } from '../src/lib/server/cdj/cues';
import { waveforms } from '../src/lib/server/analysis/waveform';
import { readStickAnalysis, readStickTrack, sameAnalysis } from '../src/lib/server/stick/stickAnalysis';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// --- Fixture: 32 beats at 120 BPM, the five cues from the cdj decoder test.
const rate = 22050;
const samples = Float32Array.from({ length: rate * 20 }, (_, i) => 0.5 * Math.sin(i / 3) * (i % 11025 < 2000 ? 1 : 0.1));
const w = waveforms(samples, rate);
const vbr = new Uint8Array(1604).fill(7);
const firstBeat = 250;
const beats = Array.from({ length: 32 }, (_, k) => ({ beatInBar: (k % 4) + 1, tempoCenti: 12000, timeMs: firstBeat + k * 500 }));
const base = buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats, waveforms: w, vbr });
const cuesIn: Cue[] = [
	{ start: 1.5, num: 0, name: 'in', rgb: [255, 0, 0] },
	{ start: 4, num: 2, name: '' },
	{ start: 6, num: 4, name: 'drop', rgb: [0, 0, 255] },
	{ start: 8, end: 10, num: -1, name: 'loop' },
	{ start: 12, num: -1, name: '' },
];
const filesWith = (cues: Cue[], from = base) => ({ dat: withCues(from.dat, 'DAT', cues, 120), ext: withCues(from.ext, 'EXT', cues, 120) });
const files = filesWith(cuesIn);
const a = readStickAnalysis(files);

// reads the .EXT
const padE = a.cues.find((c) => c.num === 4);
const loop = a.cues.find((c) => c.endMs !== null);
assert(a.cues.length === 5, `reads the .EXT: 5 cues (${a.cues.length})`);
assert(padE?.name === 'drop' && padE.colour !== null, 'pad E keeps its name and colour');
assert(loop?.endMs === 10000 && loop.ms === 8000, 'loop end read');
assert(a.cues.filter((c) => c.num < 0).every((c) => c.colour === null), 'memory cues have no colour');
assert(
	JSON.stringify(a.grid) === JSON.stringify({ tempoCenti: 12000, firstBeatMs: firstBeat, firstBeatInBar: 1, offsetMs: 0, variable: false }),
	`grid read (${JSON.stringify(a.grid)})`,
);
assert(a.listsDisagree === false, 'Booth-written lists agree');

// order ignored
assert(sameAnalysis(a, readStickAnalysis(filesWith([...cuesIn].reverse()))), 'order ignored');

// a duplicate counts (Review Focus 5)
const dup = readStickAnalysis(filesWith([...cuesIn, { start: 12, num: -1, name: '' }]));
assert(dup.cues.length === 6 && !sameAnalysis(a, dup), 'a duplicate memory cue counts as a change');
assert(sameAnalysis(dup, readStickAnalysis(filesWith([...cuesIn, { start: 12, num: -1, name: '' }]))), 'same duplicate list read twice is the same');

// nudge changes the grid
const nudgedDat = new Uint8Array(files.dat);
const pqtz = readSections(nudgedDat).sections.find((s) => s.tag === 'PQTZ')!;
new DataView(nudgedDat.buffer).setUint32(pqtz.bytes.byteOffset - nudgedDat.byteOffset + 16, 0x0008ff58);
const nudged = readStickAnalysis({ dat: nudgedDat, ext: files.ext });
assert(nudged.grid?.offsetMs === -168 && !sameAnalysis(a, nudged), 'a nudge changes the grid');

// variable tempo
const varBeats = beats.map((b, k) => (k < 16 ? b : { ...b, tempoCenti: 12400 }));
const varFiles = filesWith(cuesIn, buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats: varBeats, waveforms: w, vbr }));
assert(readStickAnalysis(varFiles).grid?.variable === true, 'two tempos read as variable');

// no beats → no grid
const noBeats = filesWith(cuesIn, buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats: [], waveforms: w, vbr }));
assert(readStickAnalysis(noBeats).grid === null, 'no beats gives no grid');

// all cues removed (Review Focus 1)
const cleared = readStickAnalysis(filesWith([]));
assert(cleared.cues.length === 0 && !sameAnalysis(a, cleared), 'all cues removed reads as a change, not the same');

// only the .DAT changed (Review Focus 4)
const datOnly = readStickAnalysis({ dat: withCues(base.dat, 'DAT', [...cuesIn, { start: 14, num: 1, name: '' }], 120), ext: files.ext });
assert(datOnly.listsDisagree === true, 'a cue only in the .DAT flags the lists as disagreeing');
const datReordered = readStickAnalysis({ dat: withCues(base.dat, 'DAT', [...cuesIn].reverse(), 120), ext: files.ext });
assert(datReordered.listsDisagree === false, 'a reordered .DAT still agrees');

// missing / no-ext / cut short (Review Focus 2, 3)
const root = mkdtempSync(join(tmpdir(), 'booth-readback-'));
const slot = { folder: '/PIONEER/USBANLZ/P001/0000ABCD', stem: 'ANLZ0000' };
const dir = join(root, slot.folder);
mkdirSync(dir, { recursive: true });
const datPath = join(dir, `${slot.stem}.DAT`);
const extPath = join(dir, `${slot.stem}.EXT`);
writeFileSync(datPath, files.dat);
writeFileSync(extPath, files.ext);
const ok = readStickTrack(root, slot);
assert(ok.ok && sameAnalysis(ok.analysis, a), 'reads a track off the stick');
rmSync(datPath);
const noDat = readStickTrack(root, slot);
assert(!noDat.ok && noDat.reason === 'missing', 'no .DAT → missing');
writeFileSync(datPath, files.dat);
rmSync(extPath);
const noExt = readStickTrack(root, slot);
assert(!noExt.ok && noExt.reason === 'no-ext', 'no .EXT beside a good .DAT → no-ext, not a fallback');
writeFileSync(extPath, files.ext.subarray(0, Math.floor(files.ext.length / 2)));
const cut = readStickTrack(root, slot);
assert(!cut.ok && cut.reason === 'unreadable', '.EXT cut short → unreadable');
rmSync(root, { recursive: true, force: true });

if (failures) process.exit(1);
