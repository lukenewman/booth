// Booth's grid against rekordbox's: do the beats line up, and if not, how do they differ.
import { beatsOfGrid, beatsOfSections, compareGrids, disagrees, isVariableTempo, type Beat } from '../src/lib/deck/compareGrids';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const DUR = 300_000;
const grid = (bpm: number, firstBeatMs = 0, firstBeatInBar = 1) => beatsOfGrid({ firstBeatMs, firstBeatInBar, periodMs: 60000 / bpm }, DUR);

const same = compareGrids(grid(120), 120, grid(120), 120)!;
assert(same.diff === 'agree' && same.aligned === 1 && same.relation === 'same' && !disagrees(same), 'identical grids agree');

const dbl = compareGrids(grid(120), 120, grid(60), 60)!;
assert(dbl.diff === 'agree' && dbl.relation === 'double', 'half-tempo rekordbox grid on every other beat agrees (double)');

const half = compareGrids(grid(60), 60, grid(120), 120)!;
assert(half.diff === 'agree' && half.relation === 'half', 'the other way round is half');

const bar1 = compareGrids(grid(120), 120, grid(120, 0, 2), 120)!;
assert(bar1.diff === 'bar1' && bar1.aligned === 1 && !disagrees(bar1), 'bar 1 one beat later');

const halfBeat = compareGrids(grid(120), 120, grid(120, 250), 120)!;
assert(halfBeat.diff === 'half_beat' && Math.abs(Math.abs(halfBeat.medianGapMs) - 250) < 1 && disagrees(halfBeat), 'half a beat out');

const offset = compareGrids(grid(120), 120, grid(120, 60), 120)!;
assert(offset.diff === 'offset' && Math.abs(offset.medianGapMs - 60) < 1, '60 ms out is an offset');

const drift = compareGrids(grid(120), 120, grid(120.5), 120.5)!;
assert(drift.diff === 'drift' && drift.relation === 'other', '120 vs 120.5 drifts');

const tempo = compareGrids(grid(120), 120, grid(128), 128)!;
assert(tempo.diff === 'tempo', '120 vs 128 is another tempo');

const jump = beatsOfSections([{ startMs: 0, bpm: 120, beatInBar: 1 }, { startMs: 150_200, bpm: 120, beatInBar: 1 }], DUR);
const jumped = compareGrids(grid(120), 120, jump, 120)!;
assert(jumped.aligned > 0.4 && jumped.aligned < 0.6, `a 200 ms jump half way lines up about half (${jumped.aligned.toFixed(2)})`);
assert(!isVariableTempo([{ startMs: 0, bpm: 120, beatInBar: 1 }, { startMs: 150_200, bpm: 120.004, beatInBar: 1 }]), 'same tempo is not variable');
assert(isVariableTempo([{ startMs: 0, bpm: 120, beatInBar: 1 }, { startMs: 150_000, bpm: 124, beatInBar: 1 }]), '120 then 124 is variable');

const few: Beat[] = grid(120).slice(0, 5);
assert(compareGrids(few, 120, grid(120), 120) === null && compareGrids(grid(120), 120, few, 120) === null, 'fewer than 8 beats gives no comparison');

// Sections: each runs until the next starts; bar place is carried.
const secs = beatsOfSections([{ startMs: 0, bpm: 120, beatInBar: 3 }], 2200);
assert(secs.length === 5 && secs[0].inBar === 3 && secs[2].inBar === 1 && secs[4].inBar === 3, 'section beats carry the bar place');

if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
