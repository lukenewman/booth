/**
 * A phone session applied on the laptop, the way plan 2 will deliver it.
 * Load-bearing claims (spec section 7, behaviours 1, 3, 5 and 7):
 *  - a batch of phone edits lands, journalled as phone edits at their own times;
 *  - the same fact edited on both: the newer wins regardless of arrival order;
 *  - applying the whole batch twice changes nothing: same database, no new log entries;
 *  - edits whose targets went away are skipped and reported, and nothing is deleted.
 *
 * Run: bun verify scripts/verify-edit-replay.ts
 */
import { applyEdit, type ApplyResult } from '../src/lib/server/edits/apply';
import type { EditEntry } from '../src/lib/server/edits/types';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

function dump(db: ReturnType<typeof makeFixture>['db']): string {
  const q = (sql: string) => JSON.stringify(db.prepare(sql).all());
  return [
    q(`SELECT id, starred_at IS NOT NULL AS s, note, tapped_bpm FROM track ORDER BY id`),
    q(`SELECT id, vetted_at IS NOT NULL AS v FROM release ORDER BY id`),
    q(`SELECT id, name, target_minutes FROM playlist ORDER BY id`),
    q(`SELECT id, playlist_id, name, position FROM playlist_section ORDER BY id`),
    q(`SELECT id, section_id, track_id, position FROM playlist_track ORDER BY id`),
    q(`SELECT playlist_id, release_id, position FROM playlist_release ORDER BY playlist_id, release_id`),
  ].join('\n');
}

const { db, release, tracks: [t1, t2, t3], deps, at, rowCounts } = makeFixture();
const counts = rowCounts();

// The laptop edits t1's note at +100s while the phone is offline from the laptop.
applyEdit(db, { at: at(100), origin: 'desktop', body: { type: 'track.note', trackId: t1, note: 'laptop' } }, deps);

const phone: EditEntry[] = [
  { at: at(10), origin: 'phone', body: { type: 'track.star', trackId: t1, starred: true } },
  { at: at(20), origin: 'phone', body: { type: 'track.note', trackId: t1, note: 'phone, older' } },
  { at: at(30), origin: 'phone', body: { type: 'release.vet', releaseId: release, vetted: true } },
  { at: at(40), origin: 'phone', body: { type: 'playlist.create', playlistId: 'G', unsortedId: 'GU', name: 'Club', targetMinutes: 90, rule: null } },
  { at: at(41), origin: 'phone', body: { type: 'section.add', playlistId: 'G', sectionId: 'GS', name: 'Peak' } },
  { at: at(42), origin: 'phone', body: { type: 'entry.add', playlistId: 'G', entryId: 'E1', trackId: t2, sectionId: 'GS' } },
  { at: at(43), origin: 'phone', body: { type: 'entry.add', playlistId: 'G', entryId: 'E2', trackId: t3, sectionId: 'GS' } },
  { at: at(44), origin: 'phone', body: { type: 'entry.move', playlistId: 'G', entryId: 'E2', sectionId: 'GS', index: 0 } },
  { at: at(45), origin: 'phone', body: { type: 'track.star', trackId: 'FORGOTTEN', starred: true } },
  { at: at(46), origin: 'phone', body: { type: 'entry.remove', playlistId: 'DELETED', entryId: 'X' } },
];

const first: ApplyResult[] = phone.map((e) => applyEdit(db, e, deps));
const statuses = first.map((r) => r.status);
assert(statuses.filter((s) => s === 'applied').length === 7, `seven apply: ${statuses}`);
assert(statuses[1] === 'stale', `the older phone note loses to the laptop's: ${statuses[1]}`);
assert(statuses[8] === 'missing' && statuses[9] === 'missing', `gone targets are missing: ${statuses.slice(8)}`);
const note = (db.prepare(`SELECT note FROM track WHERE id = ?`).get(t1) as { note: string }).note;
assert(note === 'laptop', `newest note kept: ${note}`);
const phoneEntries = deps.log.journal.filter((x) => x.origin === 'phone');
assert(phoneEntries.length > 0 && phoneEntries.every((x) => phone.some((e) => e.at === x.at)), 'every phone log entry carries its own time');
phone.forEach((e, i) => {
  if (first[i].status === 'applied') assert(phoneEntries.some((x) => x.at === e.at), `applied phone edit ${i} journalled at its own time`);
});

// The same batch again: nothing changes.
const before = dump(db);
const logBefore = deps.log.journal.length;
const second = phone.map((e) => applyEdit(db, e, deps).status);
assert(second.every((s) => s === 'stale' || s === 'missing'), `second pass applies nothing: ${second}`);
assert(dump(db) === before, 'database unchanged by the second pass');
assert(deps.log.journal.length === logBefore, 'no new log entries on the second pass');

// Arrival order doesn't matter: a fresh library, same edits in reverse, same answer.
const other = makeFixture();
const remap = (e: EditEntry): EditEntry => JSON.parse(JSON.stringify(e).replaceAll(t1, other.tracks[0]).replaceAll(t2, other.tracks[1]).replaceAll(t3, other.tracks[2]).replaceAll(release, other.release));
applyEdit(other.db, remap({ at: at(100), origin: 'desktop', body: { type: 'track.note', trackId: t1, note: 'laptop' } }), other.deps);
for (const e of [...phone].reverse()) applyEdit(other.db, remap(e), other.deps);
const otherNote = (other.db.prepare(`SELECT note FROM track WHERE id = ?`).get(other.tracks[0]) as { note: string }).note;
assert(otherNote === 'laptop', `reverse order, same winner: ${otherNote}`);

// Two devices, neither local, same fact: the newer wins in either arrival order.
for (const order of ['older first', 'newer first'] as const) {
  const f = makeFixture();
  const older: EditEntry = { at: f.at(200), origin: 'phone', body: { type: 'track.note', trackId: f.tracks[0], note: 'older' } };
  const newer: EditEntry = { at: f.at(300), origin: 'web', body: { type: 'track.note', trackId: f.tracks[0], note: 'newer' } };
  const seq = order === 'older first' ? [older, newer] : [newer, older];
  const results = seq.map((e) => applyEdit(f.db, e, f.deps).status);
  const n = (f.db.prepare(`SELECT note FROM track WHERE id = ?`).get(f.tracks[0]) as { note: string }).note;
  assert(n === 'newer', `${order}: newest note wins, got ${n}`);
  if (order === 'newer first') assert(results[1] === 'stale', `${order}: the older edit is stale: ${results}`);
}

const after = rowCounts();
assert(after.tracks === counts.tracks && after.releases === counts.releases, 'no track or release row deleted');

console.log('OK: a phone session replays once, newest wins in any order, gone targets are skipped');
