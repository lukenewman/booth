// The click's scheduling decisions (no AudioContext): each beat once, silence paused, seek and grid change reset.
import { planClick, freshClick, BAR_HZ, BEAT_HZ } from '../src/lib/deck/click';
import type { DeckGrid } from '../src/lib/deck/types';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const mk = (firstBeatMs: number, firstBeatInBar = 1): DeckGrid => ({ periodMs: 500, firstBeatMs, firstBeatInBar, bpm: 120, tempoCenti: 12000, source: 'booth' });
const grid = mk(100);

// Steady playback: 25 ms ticks over 3 s, every beat exactly once.
let s = freshClick();
const seen: number[] = [];
for (let t = 0; t <= 3000; t += 25) {
	const p = planClick(s, grid, t, true);
	s = p.state;
	seen.push(...p.beats.map((b) => b.ms));
}
const expected = [100, 600, 1100, 1600, 2100, 2600, 3100];
assert(JSON.stringify(seen) === JSON.stringify(expected), `each beat once: ${seen.join(',')}`);

// Paused: nothing, and resuming starts clean.
let p = planClick(freshClick(), grid, 90, false);
assert(p.beats.length === 0, 'paused schedules nothing');
s = planClick(freshClick(), grid, 90, true).state;
p = planClick(s, grid, 1000, false);
assert(p.beats.length === 0 && p.state.timeMs === null, 'pausing mid-track schedules nothing and forgets the reading');

// Seek: a jump over 150 ms re-schedules the beat just ahead, even one already given.
s = freshClick();
for (let t = 0; t <= 1100; t += 25) s = planClick(s, grid, t, true).state;
p = planClick(s, grid, 580, true); // back 520 ms; beat at 600 is ahead again
assert(p.beats.length === 1 && p.beats[0].ms === 600, 'backward seek re-locks on the next beat');
p = planClick(s, grid, 5030, true);
assert(p.beats.length === 1 && p.beats[0].ms === 5100, 'forward seek re-locks on the next beat');
// The 150 ms boundary, on a grid with a beat every 100 ms so the window after a step holds a beat.
// Seeding at 590 hands out 600. Stepping back to 440 looks at beat 500, which a continuing run
// suppresses (500 is before 600) and a reset hands out again.
const fast = { ...grid, periodMs: 100, firstBeatMs: 0 };
s = planClick(freshClick(), fast, 590, true).state;
assert(s.lastBeatMs === 600, 'seed gave beat 600');
p = planClick(s, fast, 590 - 150, true);
assert(p.beats.length === 0 && !p.cut, 'a 150 ms step is playback: nothing re-given, no cut');
p = planClick(s, fast, 590 - 151, true);
assert(p.beats.length === 1 && p.beats[0].ms === 500 && p.cut, 'a 151 ms step is a seek: resets, re-gives 500, cuts');
p = planClick(s, fast, 590 + 151, true);
assert(p.cut, 'a 151 ms step forward cuts too');
p = planClick(s, fast, 520, true);
assert(p.beats.length === 0 && !p.cut, 'a small step back keeps what was given');

// Cuts: pause, no grid and grid change silence what was already scheduled; steady playback never does.
s = planClick(freshClick(), grid, 590, true).state;
assert(planClick(s, grid, 600, false).cut, 'pause cuts');
assert(planClick(planClick(s, grid, 600, false).state, grid, 625, false).cut === false, 'a second paused tick does not cut');
assert(planClick(planClick(s, grid, 600, true).state, null, 625, true).cut && !planClick(planClick(planClick(s, grid, 600, true).state, null, 625, true).state, null, 650, true).cut, 'gridless cuts once, then stays quiet');
assert(planClick(s, grid, 600, true).cut === false, 'steady playback does not cut');
assert(planClick(s, { ...grid }, 600, true).cut, 'a new grid object cuts');

// New grid object: resets, even with the same numbers.
s = planClick(freshClick(), grid, 590, true).state;
p = planClick(s, { ...grid }, 600, true);
assert(p.beats.length === 1 && p.beats[0].ms === 600, 'a new grid object resets');
p = planClick(s, grid, 600, true);
assert(p.beats.length === 0, 'same grid keeps going without repeating 600');
s = planClick(freshClick(), grid, 600, true).state;
p = planClick(s, grid, 625, true);
assert(p.beats.length === 0, 'same grid, same beat: no double');

// Frequencies: bar lines 1.5 kHz, others 1 kHz.
const g2 = mk(0, 3); // beats in bar: 3, 4, 1, 2, 3...
p = planClick(freshClick(), g2, 0, true);
assert(p.beats[0].hz === BEAT_HZ && BEAT_HZ === 1000, 'beat 3 is 1 kHz');
const hz: number[] = [];
s = freshClick();
for (let t = 0; t <= 2000; t += 25) { const q = planClick(s, g2, t, true); s = q.state; hz.push(...q.beats.map((b) => b.hz)); }
assert(JSON.stringify(hz) === JSON.stringify([1000, 1000, 1500, 1000, 1000]) && BAR_HZ === 1500, 'bar line (first beat in bar 3 -> third beat) is 1.5 kHz');

// No grid: nothing.
assert(planClick(freshClick(), null, 0, true).beats.length === 0, 'no grid, no click');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
