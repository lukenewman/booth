// Files opened in the deck jump the analysis queue, ahead of sticks; the list is short.
import { wantSoon, deckPriorityFiles } from '../src/lib/server/deck/priority';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

for (const f of ['a', 'b', 'c']) wantSoon(f);
assert(deckPriorityFiles().join() === 'c,b,a', 'newest first');
wantSoon('a');
assert(deckPriorityFiles().join() === 'a,c,b', 'reopening moves to the front, no duplicate');
for (const f of ['d', 'e', 'f', 'g']) wantSoon(f);
assert(deckPriorityFiles().length === 5 && deckPriorityFiles()[0] === 'g', 'keeps the last five');
assert(wantSoon('h') === true, 'a new file kicks the queue');
assert(wantSoon('h') === false, 'asking again for the file already in front does not rescan the library');
assert(wantSoon('c') === true && wantSoon('h') === true, 'moving another file to the front kicks again');
if (failures) process.exit(1);
