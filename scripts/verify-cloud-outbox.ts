/**
 * The desktop's queue of edits for the cloud. Load-bearing:
 *  - entries come out in the order they went in, with the time applyEdit applied;
 *  - removing through a seq removes only those;
 *  - state survives as plain key/values.
 * (applyLocal enqueueing only when a cloud is configured is checked end to end in Task 8.)
 *
 * Run: bun verify scripts/verify-cloud-outbox.ts
 */
import { enqueue, getState, outboxCount, peek, remove, setState } from '../src/lib/server/cloud/outbox';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, tracks, at } = makeFixture();
enqueue(db, { at: at(1), body: { type: 'track.star', trackId: tracks[0], starred: true } });
enqueue(db, { at: at(2), body: { type: 'track.note', trackId: tracks[0], note: 'x' } });
enqueue(db, { at: at(3), body: { type: 'track.note', trackId: tracks[1], note: 'y' } });
const items = peek(db);
assert(items.length === 3 && items[0].body.type === 'track.star' && items[2].at === at(3), 'in order with their times');
remove(db, items[1].seq);
assert(outboxCount(db) === 1 && peek(db)[0].seq === items[2].seq, 'removed through seq');
assert(getState(db, 'cursor') === null, 'no state yet');
setState(db, 'cursor', '42');
assert(getState(db, 'cursor') === '42', 'state kept');
setState(db, 'cursor', '43');
assert(getState(db, 'cursor') === '43', 'state overwritten on the same key');
enqueue(db, { at: at(4), body: { type: 'track.note', trackId: tracks[2], note: 'z' } });
const later = peek(db);
remove(db, items[2].seq);
assert(later.length === 2 && outboxCount(db) === 1 && peek(db)[0].seq === later[1].seq && peek(db)[0].at === at(4), 'remove through a seq leaves the later entries intact');
console.log('OK: the desktop outbox keeps edits in order until the cloud has them');
