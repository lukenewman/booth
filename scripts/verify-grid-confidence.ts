// How well a tracker's beats fit its grid: the share within 25 ms.
import { fitGrid, gridConfidence } from '../src/lib/server/analysis/grid';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const steady = Array.from({ length: 200 }, (_, k) => 100 + k * 500);
const g = fitGrid(steady)!;
assert(gridConfidence(g, steady) === 1, 'a steady track fits fully');

// Live drumming: beats wander ±40 ms around the grid.
let s = 7;
const rand = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32);
const loose = steady.map((b) => b + (rand() - 0.5) * 80);
const gl = fitGrid(loose)!;
const c = gridConfidence(gl, loose);
assert(c > 0.4 && c < 0.8, `a wandering track fits partly (${c.toFixed(2)})`);
assert(gridConfidence(g, []) === 0, 'no beats: zero');

if (failures) process.exit(1);
console.log('all ok');
