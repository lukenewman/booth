/**
 * Backup progress: a percentage, and time remaining from the recent copy
 * speed (BOO-113). Pure; no disk, no database.
 *
 * Run: bun verify scripts/verify-backup-eta.ts
 */
import { backupProgress, formatRemaining } from '../src/lib/backupEta';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const GB = 1e9;
// Nothing copied yet: a percentage of 0, no guess at the time.
let p = backupProgress([{ at: 0, bytes: 0 }], 10 * GB);
assert(p.percent === 0 && p.remainingMs === null, `no guess before copying starts, got ${JSON.stringify(p)}`);

// 100 MB/s steadily for 20 s: 2 GB of 10 done, 8 GB left, 80 s.
const steady = Array.from({ length: 11 }, (_, i) => ({ at: i * 2000, bytes: i * 0.2 * GB }));
p = backupProgress(steady, 10 * GB);
assert(p.percent === 20, `20%, got ${p.percent}`);
assert(p.remainingMs !== null && Math.abs(p.remainingMs - 80_000) < 1000, `about 80 s left, got ${p.remainingMs}`);

// Too little to go on (under 10 s of copying): no guess yet.
p = backupProgress(steady.slice(0, 3), 10 * GB);
assert(p.remainingMs === null, `no guess from 4 s of samples, got ${p.remainingMs}`);

// The speed changed: only the last minute counts. Slow at first (10 MB/s for 2 min), then 100 MB/s for 60 s.
const slowThenFast = [
  ...Array.from({ length: 61 }, (_, i) => ({ at: i * 2000, bytes: i * 2 * 0.01 * GB })),
  ...Array.from({ length: 30 }, (_, i) => ({ at: 122_000 + (i + 1) * 2000, bytes: 1.2 * GB + (i + 1) * 0.2 * GB })),
];
p = backupProgress(slowThenFast, 20 * GB);
const left = 20 * GB - slowThenFast.at(-1)!.bytes;
assert(p.remainingMs !== null && Math.abs(p.remainingMs - (left / (0.1 * GB)) * 1000) < 3000, `judged on the recent 100 MB/s, got ${p.remainingMs}`);

// Stalled (no progress in the window): no guess rather than "forever".
const stalled = Array.from({ length: 11 }, (_, i) => ({ at: i * 2000, bytes: GB }));
assert(backupProgress(stalled, 10 * GB).remainingMs === null, 'no guess while stalled');

// Never over 100%, and a zero total doesn't divide by zero.
assert(backupProgress([{ at: 0, bytes: 5 }], 0).percent === 0, 'zero total reads 0%');
assert(backupProgress([{ at: 0, bytes: 11 }], 10).percent === 100, 'capped at 100%');

// How it reads.
assert(formatRemaining(40_000) === 'under a minute left', formatRemaining(40_000));
assert(formatRemaining(5 * 60_000) === 'about 5 min left', formatRemaining(5 * 60_000));
assert(formatRemaining(95 * 60_000) === 'about 1 h 35 min left', formatRemaining(95 * 60_000));
assert(formatRemaining(3 * 3600_000) === 'about 3 h left', formatRemaining(3 * 3600_000));

console.log('PASS verify-backup-eta');
