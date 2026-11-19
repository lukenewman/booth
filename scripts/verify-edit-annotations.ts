/**
 * Annotation edits through applyEdit. Load-bearing claims:
 *  - a phone edit applies, lands in the history log with origin and time, and queues a managed-file write;
 *  - newest wins: an older phone edit to the same fact is skipped and changes nothing;
 *  - a desktop edit applies even when a phone edit with a later clock time exists (phone clock running fast);
 *  - the same edit twice changes nothing the second time: no second log entry, no second file write;
 *  - an edit for a track that's gone is "missing" and changes nothing;
 *  - out-of-range tempo and bad genres are refused with 400.
 *
 * Run: bun verify scripts/verify-edit-annotations.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, release, tracks: [t1, t2], deps, at, entry, rowCounts } = makeFixture();
const starredAt = (id: string) => (db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(id) as { starred_at: string | null }).starred_at;
const note = (id: string) => (db.prepare(`SELECT note FROM track WHERE id = ?`).get(id) as { note: string | null }).note;

// A phone star applies, is journalled as a phone edit at its own time, and queues a file write.
let r = applyEdit(db, entry({ type: 'track.star', trackId: t1, starred: true }, at(10)), deps);
assert(r.status === 'applied', `phone star applies: ${r.status}`);
assert(starredAt(t1) !== null, 'track is starred');
const j = deps.log.journal.at(-1)!;
assert(j.origin === 'phone' && j.at === at(10) && (j.body as { action: string }).action === 'star', `journalled as phone at its time: ${JSON.stringify(j)}`);
assert(JSON.stringify(deps.log.ownedTracks.at(-1)) === JSON.stringify([t1]), 'managed-file write queued');

// The same edit again changes nothing.
const journalBefore = deps.log.journal.length;
const writesBefore = deps.log.ownedTracks.length;
r = applyEdit(db, entry({ type: 'track.star', trackId: t1, starred: true }, at(10)), deps);
assert(r.status === 'stale', `a repeat is stale: ${r.status}`);
assert(deps.log.journal.length === journalBefore && deps.log.ownedTracks.length === writesBefore, 'a repeat writes no log entry and queues no file write');

// An older phone unstar loses to the newer star.
r = applyEdit(db, entry({ type: 'track.star', trackId: t1, starred: false }, at(5)), deps);
assert(r.status === 'stale' && starredAt(t1) !== null, 'an older unstar is skipped');

// Phone clock running fast: a phone note "at" +1h, then a desktop note now. The desktop one still applies.
r = applyEdit(db, entry({ type: 'track.note', trackId: t2, note: 'from phone' }, at(3600)), deps);
assert(r.status === 'applied' && note(t2) === 'from phone', 'phone note applies');
r = applyEdit(db, entry({ type: 'track.note', trackId: t2, note: 'from laptop' }, at(20), 'desktop'), deps);
assert(r.status === 'applied' && note(t2) === 'from laptop', `a desktop edit always applies locally: ${r.status} ${note(t2)}`);

// Missing target: reported, and nothing changes.
const missBefore = { journal: deps.log.journal.length, tracks: deps.log.ownedTracks.length, releases: deps.log.ownedReleases.length, rows: JSON.stringify(rowCounts()) };
r = applyEdit(db, entry({ type: 'track.star', trackId: 'GONE', starred: true }, at(30)), deps);
assert(r.status === 'missing', `star on a missing track: ${r.status}`);
r = applyEdit(db, entry({ type: 'release.vet', releaseId: 'GONE', vetted: true }, at(30)), deps);
assert(r.status === 'missing', `vet on a missing release: ${r.status}`);
assert(
  deps.log.journal.length === missBefore.journal && deps.log.ownedTracks.length === missBefore.tracks &&
    deps.log.ownedReleases.length === missBefore.releases && JSON.stringify(rowCounts()) === missBefore.rows,
  'missing targets write no log entry, queue no file write, and add or remove no rows',
);

// Refusals.
r = applyEdit(db, entry({ type: 'track.bpm', trackId: t1, bpm: 900 }, at(40)), deps);
assert(r.status === 'refused' && r.code === 400, `out-of-range tempo refused: ${r.status} ${r.code}`);
r = applyEdit(db, entry({ type: 'release.tags', releaseId: release, tags: { genres: ['Not A Genre'], styles: [] } }, at(40)), deps);
assert(r.status === 'refused' && r.code === 400, `invalid genres refused: ${r.status} ${r.code}`);

// Vetting queues a release write; a cleared tempo is journalled as null.
r = applyEdit(db, entry({ type: 'release.vet', releaseId: release, vetted: true }, at(50)), deps);
assert(r.status === 'applied' && deps.log.ownedReleases.at(-1) === release, 'vet applies and queues a release write');
r = applyEdit(db, entry({ type: 'track.bpm', trackId: t1, bpm: 124 }, at(60)), deps);
assert(r.status === 'applied', 'tempo applies');
r = applyEdit(db, entry({ type: 'track.bpm', trackId: t1, bpm: null }, at(61)), deps);
assert(r.status === 'applied' && (deps.log.journal.at(-1)!.body as { value: unknown }).value === null, 'cleared tempo journalled as null');

console.log('OK: annotation edits apply once, newest wins, desktop edits always land locally');
