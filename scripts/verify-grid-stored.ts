// A stored grid (folded period, offset, bar phase, time-base shift) must rebuild
// exactly the beats gridBeats produces from the tracker's raw output.
import { fitGrid, gridBeats, storedGrid, beatsFromStored, storedBpm } from '../src/lib/server/analysis/grid';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// 190 BPM tracker output (above 180, so it folds to 95), downbeats every 8th tracker beat.
const period = 60000 / 190;
const beats = Array.from({ length: 400 }, (_, k) => 123 + k * period + (k % 7 === 0 ? 4 : 0));
const downbeats = beats.filter((_, k) => k % 8 === 1);
const fitted = fitGrid(beats)!;
const direct = gridBeats(fitted, downbeats, 140_000, 19.6);
const g = storedGrid(fitted, downbeats, 19.6);
const rebuilt = beatsFromStored(g, 140_000);
assert(JSON.stringify(direct) === JSON.stringify(rebuilt), 'stored grid rebuilds the same beats');
assert(Math.abs(storedBpm(g) - 95) < 0.05, `folded tempo is 95 (got ${storedBpm(g)})`);
assert(g.barPhase >= 0 && g.barPhase < 4, 'bar phase is 0..3');
assert(rebuilt.every((b) => b.timeMs >= 0 && b.timeMs < 140_000), 'beats stay inside the track');
// A 4-second interlude has too few beats to fit.
assert(fitGrid(beats.slice(0, 5)) === null, 'too few beats gives no grid');
assert(beatsFromStored(g, 0).length === 0, 'zero duration gives no beats');

if (failures) process.exit(1);
