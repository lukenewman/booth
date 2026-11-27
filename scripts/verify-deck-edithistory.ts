import { history, saver, type EditState } from '../src/lib/deck/editHistory';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const st = (firstBeatMs: number): EditState => ({ spec: { tempoCenti: 12000, firstBeatMs, firstBeatInBar: 1 }, kind: 'edited' });

const h = history(3);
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

if (failures) process.exit(1);
console.log('all ok');
