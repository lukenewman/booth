// Deck geometry: beats and cues in a window, time↔x, zoom.
import { scrollViewport, msToX, xToMs, beatsIn, cuesIn, needsDecoded, columnRange, ZOOM_SPANS_MS, DEFAULT_SPAN_INDEX } from '../src/lib/deck/geometry';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const near = (a: number, b: number, tol = 0.5) => Math.abs(a - b) <= tol;

const v = scrollViewport(10_000, 8000, 800);
assert(near(msToX(v, 10_000), 320), 'playhead at 40% of the width');
assert(near(xToMs(v, msToX(v, 12_345)), 12_345), 'x and ms invert');
assert(ZOOM_SPANS_MS[DEFAULT_SPAN_INDEX] === 8000, 'default span 8 s');

const grid = { periodMs: 500, firstBeatMs: 100, firstBeatInBar: 3, bpm: 120, source: 'booth' as const };
const beats = beatsIn(grid, 0, 2100);
assert(beats.map((b) => b.ms).join() === '100,600,1100,1600,2100', 'beats in window, inclusive');
assert(beats.map((b) => b.bar).join() === 'false,false,true,false,false', 'bar line every four, from the first beat\'s place');
assert(beatsIn(grid, 1_000_000, 1_000_000 + 8000).length === 16, 'deep in a long track: no walk from zero');
assert(beatsIn(grid, -500, 50).length === 0, 'nothing before the first beat');

const cues = [{ ms: 500, num: 0, name: '', rgb: null }, { ms: 9000, num: -1, name: '', rgb: null }];
assert(cuesIn(cues, 0, 1000).length === 1, 'cues in window');

assert(!needsDecoded(scrollViewport(0, 8000, 800)), '8 s over 800 px: stored columns');
assert(needsDecoded(scrollViewport(0, 1000, 800)), '1 s over 800 px: decoded audio');
assert(!needsDecoded(scrollViewport(0, 8000, 1400)), '8 s over a wide deck: still stored columns, no decode at the default zoom');
assert(!needsDecoded(scrollViewport(0, 2000, 800)), '2 s over 800 px: stored columns, a little stretched');

const [a, b] = columnRange(scrollViewport(1000, 2000, 800), 150 * 300);
assert(a === Math.floor(0.2 * 150) && b === Math.ceil(2.2 * 150), 'column range covers the window');
const [c] = columnRange(scrollViewport(0, 2000, 800), 100);
assert(c === 0, 'clamped at the start');
if (failures) process.exit(1);
