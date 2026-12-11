// BOO-312: a fitted tempo a hair off a whole BPM snaps to it when the beats fit
// as well there; a tempo that really sits between whole numbers keeps its own.
// Pure: no database, no audio.
import { fitGrid, snapToWholeBpm, storedBpm, storedGrid } from '../src/lib/server/analysis/grid';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
// Deterministic ±8 ms jitter, like a tracker's 20 ms frames.
const jitter = (k: number) => (((k * 7919) % 17) - 8);
const beatsAt = (bpm: number, n: number, start = 210) => Array.from({ length: n }, (_, k) => start + k * (60000 / bpm) + jitter(k));
const bpmOf = (beats: number[], downbeats: number[] = []) => {
	const fitted = fitGrid(beats)!;
	return { raw: storedBpm(storedGrid(fitted, downbeats, 0)), snapped: storedBpm(storedGrid(snapToWholeBpm(fitted, beats, downbeats), downbeats, 0)) };
};

// 4 minutes fitted at 124.99: at 125 the grid moves under 10 ms at either end, so the whole BPM fits as well.
const s = bpmOf(beatsAt(124.99, 500));
assert(s.raw !== 125 && s.snapped === 125, `124.99 snaps to 125 (raw ${s.raw}, snapped ${s.snapped})`);

// The same at double time, folded down: 249.98 tracker beats → 124.99 → 125.
const dbl = beatsAt(249.98, 1000);
const d = bpmOf(dbl, dbl.filter((_, k) => k % 8 === 0));
assert(d.raw !== 125 && d.snapped === 125, `double-time 249.98 folds and snaps to 125 (got ${d.snapped})`);

// 6 minutes really at 124.97: 125 would drift ±45 ms at the ends, losing beats, so it stays.
const real = bpmOf(beatsAt(124.97, 750));
assert(real.snapped === real.raw && real.raw !== 125, `124.97 over 6 minutes stays (got ${real.snapped})`);

// A live-played 6 minutes at 97.6: too far from a whole BPM to try.
const live = bpmOf(beatsAt(97.6, 585));
assert(live.snapped === live.raw && Math.abs(live.raw - 97.6) < 0.02, `97.6 stays (got ${live.snapped})`);

// 0.08 off a whole BPM over 8 minutes: the whole BPM drifts a third of a beat, so it loses beats and stays.
const near = bpmOf(beatsAt(120.08, 960));
assert(near.snapped === near.raw && Math.abs(near.raw - 120.08) < 0.02, `120.08 over 8 minutes stays (got ${near.snapped})`);

// Already whole: untouched.
const wb = beatsAt(128, 600);
const whole = fitGrid(wb)!;
assert(snapToWholeBpm(whole, wb, []) === whole, '128.00 is left as fitted');

if (failures) process.exit(1);
