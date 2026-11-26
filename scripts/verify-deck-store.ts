// Switching tracks fast: only the last track's data lands. The deck store's
// guard lives in a plain helper, since Bun can't import a runes module.
import { latest, deckKey, pollDelay } from '../src/lib/deck/latest';
import { canDecode } from '../src/lib/deck/decoded';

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

// Switching from a chosen file back to the track's default is a different file: the deck resets.
assert(deckKey('t', 'x') !== deckKey('t'), 'chosen file and default file are different keys');
assert(deckKey('t') === deckKey('t', undefined), 'same request, same key');

// Waiting on analysis backs off instead of hammering the server.
assert(pollDelay(0) === 3000 && pollDelay(3) > pollDelay(0) && pollDelay(50) === 30000, 'poll backs off to 30 s');

// Deep zoom decodes the whole file in memory: not for a long mix.
assert(canDecode(7 * 60_000) && !canDecode(2 * 3600_000) && !canDecode(null), 'no decode for a 2-hour mix or an unknown length');
if (failures) process.exit(1);
