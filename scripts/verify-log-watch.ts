// The stall watcher (BOO-353): work waiting with nothing moving is noted at ten minutes, then
// hourly, then once when it moves; time asleep doesn't count. A fake clock and made-up jobs.
import { createWatch, type JobView } from '../src/lib/server/log/watch';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

function setup() {
	const w = { now: 0, job: null as JobView | null, lines: [] as [string, string][] };
	const watch = createWatch({ jobs: { analysis: () => w.job }, log: (level, line) => void w.lines.push([level, line]), now: () => w.now });
	const minutes = (n: number, each?: (i: number) => void) => { for (let i = 0; i < n; i++) { w.now += 60_000; each?.(i); watch.tick(); } };
	return { w, watch, minutes };
}
{
	const { w, minutes } = setup();
	minutes(120);
	assert(w.lines.length === 0, 'nothing running says nothing');
	w.job = { says: '0 of 200 done', mark: '0' };
	minutes(30, (i) => (w.job = { says: `${i} of 200 done`, mark: String(i) }));
	assert(w.lines.every(([l]) => l === 'info') && w.lines.length >= 5 && w.lines.length <= 7, `a moving job reports about every five minutes (${w.lines.length})`);
	assert(w.lines[1][1].includes('analysis: ') && w.lines[1][1].includes('of 200 done'), 'saying how far it is');

	w.lines.length = 0;
	minutes(9);
	assert(!w.lines.some(([l]) => l === 'warn'), 'nine quiet minutes are fine');
	minutes(2);
	const stalls = () => w.lines.filter(([l]) => l === 'warn');
	assert(stalls().length === 1 && /nothing has moved for 10 min/.test(stalls()[0][1]) && stalls()[0][1].includes('29 of 200 done'), `ten are a stall (${stalls()[0]?.[1]})`);
	minutes(48);
	assert(stalls().length === 1, 'not repeated every minute');
	minutes(12);
	assert(stalls().length === 2 && /1 h 10 min/.test(stalls()[1][1]), `again an hour later (${stalls()[1]?.[1]})`);
	w.lines.length = 0;
	w.job = { says: '30 of 200 done', mark: '30' };
	minutes(1);
	assert(w.lines.length === 1 && /moving again/.test(w.lines[0][1]), 'and once when it moves');
	w.lines.length = 0;
	w.job = null;
	minutes(1);
	assert(w.lines.length === 1 && /finished/.test(w.lines[0][1]), 'then that it finished');
}
{
	const { w, watch, minutes } = setup();
	w.job = { says: 'x', mark: '1' };
	minutes(6);
	w.now += 8 * 60 * 60_000; // the lid was closed
	watch.tick();
	assert(!w.lines.some(([l]) => l === 'warn'), 'a night asleep is not a stall');
	assert(w.lines.some(([, t]) => /asleep/.test(t)), 'but is noted');
	minutes(12);
	assert(w.lines.some(([l]) => l === 'warn'), 'a stall after waking still is');
}
{
	const { w, minutes } = setup();
	w.job = { says: 'waiting for picks', mark: '1', waitsForPerson: true };
	minutes(90);
	assert(!w.lines.some(([l]) => l === 'warn'), 'waiting for the person is not a stall');
}
{
	const lines: string[] = [];
	let now = 0;
	const watch = createWatch({ jobs: { bad: () => { throw new Error('no such table'); }, good: () => ({ says: 'ok', mark: '1' }) }, log: (_, l) => void lines.push(l), now: () => now });
	for (let i = 0; i < 12; i++) { now += 60_000; watch.tick(); }
	assert(lines.some((l) => l.startsWith('good')), 'a job that can’t be read doesn’t stop the others');
	assert(lines.filter((l) => l.includes('no such table')).length === 1, 'and is mentioned once');
}
if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('log watch: all ok');
