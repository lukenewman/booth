/**
 * Newest wins, per fact. Load-bearing claims:
 *  - star and unstar of one track are the same fact; star and note are not;
 *  - adding and removing one playlist entry are the same fact; moving it is another;
 *  - a later time wins; an equal time is broken by origin, the same way on every device;
 *  - recording an older stamp never moves a fact's clock backwards;
 *  - a fact never edited has no stamp, so any edit wins;
 *  - a style colour's fact is keyed by the trimmed name, as the applier stores it.
 *
 * Run: bun verify scripts/verify-edit-facts.ts
 */
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { factKey, factStamp, isNewer, recordFact } from '../src/lib/server/edits/facts';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

assert(
  factKey({ type: 'track.star', trackId: 'T', starred: true }) === factKey({ type: 'track.star', trackId: 'T', starred: false }),
  'star and unstar share a fact',
);
assert(factKey({ type: 'track.star', trackId: 'T', starred: true }) !== factKey({ type: 'track.note', trackId: 'T', note: 'x' }), 'star and note differ');
assert(
  factKey({ type: 'entry.add', playlistId: 'P', entryId: 'E', trackId: 'T', sectionId: null }) === factKey({ type: 'entry.remove', playlistId: 'P', entryId: 'E' }),
  'add and remove of an entry share a fact',
);
assert(
  factKey({ type: 'entry.move', playlistId: 'P', entryId: 'E', sectionId: 'S', index: 0 }) !== factKey({ type: 'entry.remove', playlistId: 'P', entryId: 'E' }),
  'moving an entry is a different fact from its membership',
);
assert(factKey({ type: 'crate.add', playlistId: 'P', releaseId: 'R' }) === factKey({ type: 'crate.remove', playlistId: 'P', releaseId: 'R' }), 'crate add/remove share a fact');
assert(
  factKey({ type: 'style.color', style: ' Dub ', slot: 1 }) === factKey({ type: 'style.color', style: 'Dub', slot: 2 }),
  'a padded style name is the same colour fact as the trimmed one',
);
assert(factKey({ type: 'discogs.changed', discogsReleaseId: 1, change: 'add' }) === null, 'a Discogs change has no fact: Discogs is the truth');

const a = { at: '2026-11-18T10:00:00.000Z', origin: 'phone' };
const b = { at: '2026-11-18T10:00:01.000Z', origin: 'desktop' };
assert(isNewer(b, a) && !isNewer(a, b), 'a later time wins');
assert(isNewer({ at: a.at, origin: 'web' }, a) && !isNewer(a, { at: a.at, origin: 'web' }), 'an equal time is broken by origin');
assert(!isNewer(a, a), 'the same stamp is not newer than itself (a repeat changes nothing)');
assert(isNewer(a, null), 'any edit beats a fact never edited');

const db = new Database(':memory:');
runMigrations(db);
assert(factStamp(db, 'track:T:star') === null, 'no stamp before any edit');
recordFact(db, 'track:T:star', b);
recordFact(db, 'track:T:star', a);
const s = factStamp(db, 'track:T:star');
assert(s?.at === b.at && s.origin === 'desktop', `an older stamp never moves the clock back: ${JSON.stringify(s)}`);

console.log('OK: fact keys, newest-wins and the fact clock behave');
