import { history, saver, type EditState } from '../src/lib/deck/editHistory';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const st = (firstBeatMs: number): EditState => ({ spec: { tempoCenti: 12000, firstBeatMs, firstBeatInBar: 1 }, kind: 'edited' });

const h = history<EditState>(3);
for (let i = 0; i < 5; i++) h.push(st(i));
assert(h.size === 3 && h.pop()?.spec?.firstBeatMs === 4, 'history keeps the last few, newest first');

const sent: [string, number | null][] = [];
const s = saver(async (f, e) => { sent.push([f, e.spec?.firstBeatMs ?? null]); }, 50);
for (let i = 1; i <= 30; i++) s.schedule('A', st(i)); // holding "."
assert(s.pending('A') && sent.length === 0, 'nothing sent mid-burst');
await wait(80);
assert(sent.length === 1 && sent[0][0] === 'A' && sent[0][1] === 30, 'one save, the latest state');

// Switching track mid-burst: flush sends A's pending state for A, not for B.
s.schedule('A', st(99));
s.schedule('B', { spec: null, kind: null });
await s.flush();
assert(sent.some(([f, v]) => f === 'A' && v === 99) && sent.some(([f, v]) => f === 'B' && v === null), 'flush sends each file its own latest state');
assert(!s.pending('A') && !s.pending('B'), 'nothing left pending');


// Generic: the same history holds grid steps and cue steps.
const h2 = history<{ kind: string }>(3);
h2.push({ kind: 'grid' }); h2.push({ kind: 'cues' });
assert(h2.pop()?.kind === 'cues' && h2.size === 1, 'mixed steps, last first');

// Two saves in flight: only the newest response may land (BOO-157).
const landed: number[] = [];
const sv = saver<number>(async (key, value, seq) => {
	await new Promise((ok) => setTimeout(ok, value === 1 ? 60 : 5)); // the first save is slow
	if (sv.isLatest(key, seq)) landed.push(value);
}, 1);
sv.schedule('f', 1);
await new Promise((ok) => setTimeout(ok, 10)); // first fires
sv.schedule('f', 2);
await new Promise((ok) => setTimeout(ok, 100));
assert(landed.join() === '2', 'a slow older save never overwrites a newer one');

// flush sends what's pending now (page hide).
let sent2 = 0;
const sv2 = saver<number>(async () => { sent2++; }, 10_000);
sv2.schedule('a', 1); sv2.schedule('b', 2);
await sv2.flush();
assert(sent2 === 2 && !sv2.pending('a'), 'flush sends everything waiting');

if (failures) process.exit(1);
console.log('all ok');
