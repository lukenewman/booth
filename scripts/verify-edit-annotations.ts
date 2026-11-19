/**
 * Annotation edits through applyEdit. Load-bearing claims:
 *  - a phone edit applies, lands in the history log with origin and time, and queues a managed-file write;
 *  - newest wins: an older phone edit to the same fact is skipped and changes nothing;
 *  - a desktop edit applies even when a phone edit with a later clock time exists (phone clock running fast),
 *    stamped just after the phone's time, and that stamp is what gets journalled, recorded and returned;
 *  - times in any offset or precision compare as instants; a time that isn't one is refused (400);
 *  - the change and its fact stamp land together: if applying throws, neither does;
 *  - the same edit twice changes nothing the second time: no second log entry, no second file write;
 *  - an edit for a track that's gone is "missing" and changes nothing;
 *  - out-of-range tempo and bad genres are refused with 400.
 *
 * Run: bun verify scripts/verify-edit-annotations.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { factStamp } from '../src/lib/server/edits/facts';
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
const bumped = new Date(Date.parse(at(3600)) + 1).toISOString();
assert(r.at === bumped, `stamped 1 ms after the phone's time: ${r.at}`);
assert(deps.log.journal.at(-1)!.at === bumped && factStamp(db, `track:${t2}:note`)?.at === bumped, 'the same stamp is journalled and recorded');
r = applyEdit(db, entry({ type: 'track.note', trackId: t2, note: 'from laptop' }, at(3600)), deps);
assert(r.status === 'stale', `the phone's note can't come back over it: ${r.status}`);

// A desktop edit with no faster clock in the way keeps its own time.
r = applyEdit(db, entry({ type: 'track.star', trackId: t2, starred: true }, at(25), 'desktop'), deps);
assert(r.status === 'applied' && r.at === at(25), `own time kept: ${r.at}`);

// Times are compared as instants, in the one canonical form.
r = applyEdit(db, entry({ type: 'track.note', trackId: t1, note: 'at 11:30Z' }, '2026-11-18T11:30:00.500Z'), deps);
assert(r.status === 'applied', `canonical note: ${r.status}`);
r = applyEdit(db, entry({ type: 'track.note', trackId: t1, note: 'offset, earlier' }, '2026-11-18T12:00:00+01:00'), deps);
assert(r.status === 'stale' && note(t1) === 'at 11:30Z', `12:00+01:00 is 11:00Z, older: ${r.status}`);
r = applyEdit(db, entry({ type: 'track.note', trackId: t1, note: 'seconds only, earlier' }, '2026-11-18T11:30:00Z'), deps);
assert(r.status === 'stale', `11:30:00Z is before 11:30:00.500Z: ${r.status}`);
r = applyEdit(db, entry({ type: 'track.note', trackId: t1, note: 'offset, later' }, '2026-11-18T12:31:00+01:00'), deps);
assert(r.status === 'applied' && note(t1) === 'offset, later', `12:31+01:00 is 11:31Z, newer: ${r.status}`);
assert(r.at === '2026-11-18T11:31:00.000Z' && deps.log.journal.at(-1)!.at === r.at && factStamp(db, `track:${t1}:note`)?.at === r.at, 'journalled and recorded in canonical form');
const garbageBefore = deps.log.journal.length;
r = applyEdit(db, entry({ type: 'track.note', trackId: t1, note: 'garbage' }, 'not a time'), deps);
assert(r.status === 'refused' && r.code === 400 && note(t1) === 'offset, later' && deps.log.journal.length === garbageBefore, `garbage time refused: ${r.status} ${r.code}`);

// Atomic: a failure after the write rolls the write back, and no fact stamp is kept.
const t3 = (db.prepare(`SELECT id FROM track WHERE id NOT IN (?, ?)`).get(t1, t2) as { id: string }).id;
const throwing = { ...deps, ownedWrites: { ...deps.ownedWrites, tracks: () => { throw new Error('boom'); } } };
let threw = false;
try { applyEdit(db, entry({ type: 'track.star', trackId: t3, starred: true }, at(26)), throwing); } catch { threw = true; }
assert(threw && starredAt(t3) === null && factStamp(db, `track:${t3}:star`) === null, 'a failed apply leaves neither the star nor its stamp');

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
