/**
 * Entry and crate edits through applyEdit. Load-bearing claims:
 *  - an entry added on the phone keeps the phone's entry id, so a later move or remove finds it;
 *  - adding a track to a gig crates its record, journalled as a side effect and stamped on the crate fact;
 *  - removing a crate record takes its sketched tracks with it, journalled one by one;
 *  - a drop on a plain playlist expands to track adds; on a gig, to one crate add;
 *  - edits to an entry or crate row that's gone are "missing" and change nothing;
 *  - no track or release row is ever deleted.
 *
 * Run: bun verify scripts/verify-edit-entries.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { factStamp } from '../src/lib/server/edits/facts';
import { expandDrop } from '../src/lib/server/edits/playlists';
import { getPlaylist } from '../src/lib/server/library/playlists';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, release, tracks: [t1, t2, t3], deps, at, entry, rowCounts } = makeFixture();
const apply = (body: Parameters<typeof entry>[0], n: number) => applyEdit(db, entry(body, at(n)), deps);
const counts = rowCounts();

apply({ type: 'playlist.create', playlistId: 'G', unsortedId: 'GU', name: 'Club', targetMinutes: 120, rule: null }, 1);
apply({ type: 'section.add', playlistId: 'G', sectionId: 'GS', name: 'Peak' }, 2);

let r = apply({ type: 'entry.add', playlistId: 'G', entryId: 'E1', trackId: t1, sectionId: 'GS' }, 3);
assert(r.status === 'applied', `entry add: ${r.status} ${r.reason}`);
let d = getPlaylist(db, 'G')!;
assert(d.sections.find((s) => s.id === 'GS')!.entries.some((e) => e.entryId === 'E1'), 'phone entry id kept');
assert(d.crate.some((c) => c.releaseId === release), "adding to a gig crates the track's record");
const actions = deps.log.journal.filter((x) => x.id === 'G').map((x) => (x.body as { action: string }).action);
assert(actions.includes('track-add') && actions.includes('crate-add'), `side effect journalled: ${actions}`);
assert(factStamp(db, `crate:G:${release}`)?.at === at(3), "the crate fact carries the add's stamp, so an older removal is stale");

r = apply({ type: 'entry.move', playlistId: 'G', entryId: 'E1', sectionId: 'GU', index: 0 }, 4);
d = getPlaylist(db, 'G')!;
assert(r.status === 'applied' && d.sections.find((s) => s.id === 'GU')!.entries[0]?.entryId === 'E1', 'moved by the phone id');

apply({ type: 'entry.add', playlistId: 'G', entryId: 'E2', trackId: t2, sectionId: null }, 5);
r = apply({ type: 'entry.order', playlistId: 'G', trackIds: [t2, t1] }, 6);
d = getPlaylist(db, 'G')!;
assert(r.status === 'applied' && d.sections.find((s) => s.isUnsorted)!.entries.map((e) => e.entryId).join() === 'E2,E1', 'Unsorted reordered');

r = apply({ type: 'entry.remove', playlistId: 'G', entryId: 'E2' }, 7);
assert(r.status === 'applied' && !getPlaylist(db, 'G')!.sections.flatMap((s) => s.entries).some((e) => e.entryId === 'E2'), 'entry removed');
r = apply({ type: 'entry.remove', playlistId: 'G', entryId: 'E2' }, 8);
assert(r.status === 'missing', `removing it again is missing: ${r.status}`);
r = apply({ type: 'entry.move', playlistId: 'G', entryId: 'NOPE', sectionId: 'GU', index: 0 }, 8);
assert(r.status === 'missing', `moving a missing entry: ${r.status}`);

// Crate removal takes sketched tracks with it.
r = apply({ type: 'crate.remove', playlistId: 'G', releaseId: release }, 9);
d = getPlaylist(db, 'G')!;
assert(r.status === 'applied' && d.crate.length === 0 && d.sections.flatMap((s) => s.entries).length === 0, 'record and its tracks gone from the crate');
r = apply({ type: 'crate.remove', playlistId: 'G', releaseId: release }, 10);
assert(r.status === 'missing', `removing a record not in the crate: ${r.status}`);

// Drops.
apply({ type: 'playlist.create', playlistId: 'PL', unsortedId: 'PLU', name: 'Plain', targetMinutes: null, rule: null }, 11);
apply({ type: 'entry.add', playlistId: 'PL', entryId: 'X', trackId: t2, sectionId: null }, 12);
const plainDrop = expandDrop(db, 'PL', release);
assert(plainDrop.length === 2 && plainDrop.every((e) => e.type === 'entry.add'), `plain drop → adds for tracks not there: ${JSON.stringify(plainDrop.map((e) => e.type))}`);
assert(plainDrop.map((e) => (e as { trackId: string }).trackId).join() === [t1, t3].join(), 'in record order, skipping what is there');
const gigDrop = expandDrop(db, 'G', release);
assert(gigDrop.length === 1 && gigDrop[0].type === 'crate.add', 'gig drop → one crate add');

const after = rowCounts();
assert(after.tracks === counts.tracks && after.releases === counts.releases, 'no track or release row was deleted');

console.log('OK: entry and crate edits keep phone ids, journal side effects, and never delete library rows');
