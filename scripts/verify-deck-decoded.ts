// Envelope of decoded audio for deep zoom: min/max per pixel, exact at sample level.
import { envelope } from '../src/lib/deck/decoded';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const rate = 1000;
const samples = new Float32Array(2000);
samples[500] = 0.9; // a click at 500 ms
samples[1500] = -0.7;
const e = envelope({ rate, samples }, 0, 2000, 20); // 100 ms per pixel
assert(e.max[5] === Math.fround(0.9) && e.max[4] === 0 && e.min[15] === Math.fround(-0.7), 'peaks land in their pixels');
const z = envelope({ rate, samples }, 499, 502, 3); // 1 ms per pixel
assert(z.max[1] === Math.fround(0.9) && z.max[0] === 0 && z.max[2] === 0, 'sample-level detail');
const off = envelope({ rate, samples }, 1900, 2100, 4);
assert(off.max[3] === 0 && off.min[3] === 0, 'past the end: silence, no throw');
if (failures) process.exit(1);
