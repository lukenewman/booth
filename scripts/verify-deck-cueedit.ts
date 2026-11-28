// The deck's cue edits as pure functions: set, add, rename, recolour, move, delete; snapping to the beat.
import { addMemory, cueAt, deleteCue, hotLetter, memoryCues, moveCue, placeMs, recolourCue, renameCue, setHot, validCues } from '../src/lib/deck/cueEdit';
import type { DeckCue } from '../src/lib/deck/types';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const grid = { tempoCenti: 12000, firstBeatMs: 100, firstBeatInBar: 1 }; // a beat every 500 ms from 100
assert(placeMs(grid, 1320, false) === 1100, 'snaps to the nearest beat');
assert(placeMs(grid, 1320, true) === 1320, 'exact with Shift');
assert(placeMs(null, 1320, false) === 1320, 'no grid: at the playhead');
assert(placeMs(grid, 20, false) === 100, 'never before zero');

const rb: DeckCue[] = [{ num: 0, ms: 1000, name: 'A', rgb: null }, { num: -1, ms: 3000, name: '', rgb: null }]; // as the deck shows rekordbox's
let c = setHot(rb, 2, 5000);
assert(c.length === 3 && cueAt(c, { num: 2, ms: 0 })?.ms === 5000, 'set pad C; the others carried over (the copy-over)');
assert(rb.length === 2, 'never mutates');
c = setHot(c, 2, 6000);
assert(c.filter((x) => x.num === 2).length === 1 && cueAt(c, { num: 2, ms: 0 })!.ms === 6000, 'setting a set pad replaces it');
c = addMemory(c, 2000);
assert(memoryCues(c).map((x) => x.ms).join() === '2000,3000', 'memory cues in time order');
assert(addMemory(c, 2000.5).length === c.length, 'no second memory cue on the same spot');
c = renameCue(c, { num: -1, ms: 2000 }, '  Break  ');
assert(cueAt(c, { num: -1, ms: 2000 })!.name === 'Break', 'rename trims');
c = recolourCue(c, { num: 0, ms: 0 }, [230, 40, 40]);
assert(cueAt(c, { num: 0, ms: 0 })!.rgb![0] === 230, 'recolour a hot cue');
assert(recolourCue(c, { num: -1, ms: 2000 }, [230, 40, 40]) === c || cueAt(recolourCue(c, { num: -1, ms: 2000 }, [230, 40, 40]), { num: -1, ms: 2000 })!.rgb === null, 'memory cues stay colourless');
c = moveCue(c, { num: -1, ms: 3000 }, 2000.4);
assert(memoryCues(c).length === 2, 'moving a memory cue onto another is refused (unchanged)');
c = moveCue(c, { num: -1, ms: 3000 }, 4000);
assert(memoryCues(c).map((x) => x.ms).join() === '2000,4000', 'move');
c = deleteCue(c, { num: 2, ms: 0 });
assert(!cueAt(c, { num: 2, ms: 0 }), 'delete');
assert(validCues(c), 'still valid');
assert(hotLetter(0) === 'A' && hotLetter(7) === 'H', 'letters');
const loops: DeckCue[] = [{ num: 0, ms: 1000, end: 3000, name: '', rgb: null }];
assert(renameCue(loops, { num: 0, ms: 0 }, 'L')[0].end === 3000, 'renaming a loop keeps it a loop');
assert(moveCue(loops, { num: 0, ms: 0 }, 5000)[0].end === undefined, 'moving a loop makes it a plain cue (its length was set elsewhere)');
const memLoop: DeckCue[] = [{ num: -1, ms: 1000, name: '', rgb: null }, { num: -1, ms: 1000, end: 2000, name: '', rgb: null }];
assert(memoryCues(memLoop).length === 2, 'a memory loop and a memory cue on the same spot are both kept');
assert(Number.isInteger(placeMs(grid, 1320.123, true) * 10), 'placed times are on the 0.1 ms the server stores');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
