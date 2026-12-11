// scripts/verify-deck-gridedit.ts
// The deck's grid edits: nudge, halve, double, typed BPM, bar 1 here. Pure maths, shared with the server.
import { barOneAt, double, halve, nearestBeat, normalize, nudge, periodOf, placedBarOne, toDeckGrid, validSpec, withBpm } from '../src/lib/deck/gridEdit';
import { beatsIn } from '../src/lib/deck/geometry';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const near = (a: number, b: number, tol = 0.001) => Math.abs(a - b) <= tol;
const bars = (s: ReturnType<typeof normalize>, from: number, to: number) => beatsIn(toDeckGrid(s, 'edit'), from, to).filter((b) => b.bar).map((b) => b.ms);

// 120.00 BPM, a bar line at 100 ms.
const g = normalize(100, 1, 12000);
assert(g.firstBeatMs === 100 && g.firstBeatInBar === 1 && near(periodOf(12000), 500), 'normalize keeps a first beat already in range');
const back = normalize(100 - 500 * 7, 2, 12000);
assert(near(back.firstBeatMs, 100) && back.firstBeatInBar === 1, 'normalize moves to the first beat at or after zero, carrying the bar place');

// Nudge: later by 30, earlier by 130 wraps to the previous beat and its bar place.
assert(near(nudge(g, 30).firstBeatMs, 130), 'nudge later');
const early = nudge(g, -130);
assert(near(early.firstBeatMs, 470) && early.firstBeatInBar === 2, 'nudge earlier past zero wraps (bar 1 is now at −30, so 470 is beat 2)');
assert(near(bars(early, 0, 5000)[0], 1970), 'bar lines move with the nudge');

// Halve around 10 s: the bar line nearest 10 s stays put; tempo halves.
const nb = nearestBeat(g, 10_020);
assert(near(nb.ms, 10_100) && nb.inBar === 1, 'nearest beat and its place');
const h = halve(g, 10_020)!;
assert(h.tempoCenti === 6000 && bars(h, 9000, 11000).some((ms) => near(ms, 10_100)), 'halve keeps the nearest bar line');
const d = double(g, 10_020)!;
assert(d.tempoCenti === 24000 && bars(d, 9000, 11000).some((ms) => near(ms, 10_100)), 'double keeps the nearest bar line');
assert(halve(normalize(0, 1, 3000), 0) === null && double(normalize(0, 1, 30000), 0) === null, 'halve/double refuse to leave 20–400 BPM');

// Typed BPM: the beat nearest the playhead stays put, with its bar place.
const t = withBpm(g, 124, 20_050)!;
assert(t.tempoCenti === 12400, 'typed bpm in hundredths');
assert(beatsIn(toDeckGrid(t, 'edit'), 20_000, 20_200).some((b) => near(b.ms, 20_100)), 'typed bpm keeps the beat nearest the playhead');
assert(withBpm(g, 124.567, 0)!.tempoCenti === 12457, 'typed bpm rounds to hundredths');
assert(withBpm(g, 500, 0) === null && withBpm(g, Number.NaN, 0) === null, 'typed junk refused');
// No grid yet (no steady beat): bar 1 at the playhead.
const fresh = withBpm(null, 90, 12_345)!;
assert(bars(fresh, 12_000, 13_000).some((ms) => near(ms, 12_345)), 'typing a bpm with no grid puts bar 1 at the playhead');

// Bar 1 here: the grid shifts so a bar line sits exactly at the playhead.
const b1 = barOneAt(g, 7_330);
assert(bars(b1, 7_000, 8_000).some((ms) => near(ms, 7_330)), 'bar 1 lands on the playhead');
assert(b1.tempoCenti === g.tempoCenti, 'bar 1 keeps the tempo');

assert(validSpec(g) && !validSpec({ tempoCenti: 12000, firstBeatMs: 600, firstBeatInBar: 1 }) && !validSpec({ tempoCenti: 12000, firstBeatMs: 1, firstBeatInBar: 5 }) && !validSpec({ tempoCenti: 120.5, firstBeatMs: 1, firstBeatInBar: 1 }), 'validSpec');

// BOO-299: bar 1 placed at the first beat, then the tempo typed with the playhead far along.
// Turning around your bar 1 keeps it; turning around the playhead (the old way) moved it.
const unsure = normalize(37, 3, 12571);
const placed = barOneAt(unsure, 812);
const pivot = placedBarOne(placed, 812);
assert(pivot === 812, 'your bar 1 is found on the grid you placed it on');
const kept = withBpm(placed, 125, pivot ?? 180_000)!;
assert(bars(kept, 0, 3000).some((ms) => near(ms, 812)), 'a typed tempo keeps your bar 1 where you put it');
const old = withBpm(placed, 125, 180_000)!;
assert(!bars(old, 0, 3000).some((ms) => near(ms, 812, 5)), 'around the playhead it would have moved (the bug)');
assert(placedBarOne(nudge(placed, 3), 815) === 815 && placedBarOne(placed, 1312) === null, 'a nudged bar 1 is still found; another beat is not');
assert(placedBarOne(normalize(0, 1, 12000), 812) === null, 'a grid you replaced (undo, revert) drops it');

if (failures) process.exit(1);
console.log('all ok');
