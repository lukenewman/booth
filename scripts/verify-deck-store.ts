// Switching tracks fast: only the last track's data lands. The deck store's
// guard lives in a plain helper, since Bun can't import a runes module.
import { latest } from '../src/lib/deck/latest';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const guard = latest();
let shown: string | null = null;
async function load(id: string, delay: number) {
	const mine = guard.begin();
	await new Promise((ok) => setTimeout(ok, delay));
	if (guard.isCurrent(mine)) shown = id;
}
await Promise.all([load('slow', 80), load('fast', 5)]);
assert(shown === 'fast', 'a slow earlier response never overwrites the later track');
const a = guard.begin();
const b = guard.begin();
assert(!guard.isCurrent(a) && guard.isCurrent(b), 'only the newest call is current');
if (failures) process.exit(1);
