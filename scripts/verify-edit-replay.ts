/**
 * A phone session applied on the laptop, the way plan 2 will deliver it.
 * Load-bearing claims (spec section 7, behaviours 1, 3, 5 and 7):
 *  - a batch of phone edits lands, journalled as phone edits at their own times;
 *  - the same fact edited on both: the newer wins regardless of arrival order;
 *  - applying the whole batch twice changes nothing: same database, no new log entries;
 *  - edits whose targets went away are skipped and reported, and nothing is deleted;
 *  - laptop and cloud agree when a laptop edit meets a phone edit in opposite arrival orders:
 *    a fast phone clock, a gig add against an older crate removal, a section deleted after a fast phone move;
 *  - an older crate removal or section deletion never sweeps up a newer edit to an entry it would carry.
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

// Laptop and cloud. The laptop applies its own edit at once and phone edits later; the cloud
// gets the phone's first and the laptop's afterwards, with the time applyEdit returned.
function pair() {
  const laptop = makeFixture();
  const cloud = makeFixture();
  cloud.deps.localOrigin = 'cloud';
  const ids: [string, string][] = [[laptop.release, cloud.release], ...laptop.tracks.map((t, i) => [t, cloud.tracks[i]] as [string, string])];
  const toCloud = (e: EditEntry): EditEntry => JSON.parse(ids.reduce((j, [a, b]) => j.replaceAll(a, b), JSON.stringify(e)));
  const state = (f: ReturnType<typeof makeFixture>) => {
    const q = (sql: string) => JSON.stringify(f.db.prepare(sql).all());
    return [
      q(`SELECT position, starred_at IS NOT NULL AS s, note FROM track ORDER BY position`),
      q(`SELECT id, name, position FROM playlist_section ORDER BY id`),
      q(`SELECT pt.id, pt.section_id, t.position, pt.position AS i FROM playlist_track pt JOIN track t ON t.id = pt.track_id ORDER BY pt.id`),
      q(`SELECT pr.playlist_id, r.title FROM playlist_release pr JOIN release r ON r.id = pr.release_id ORDER BY pr.playlist_id`),
    ].join('\n');
  };
  /** Both copies see `shared` first (already synced), then each its own order of the two edits. */
  const run = (shared: EditEntry[], desktop: EditEntry, phone: EditEntry) => {
    for (const e of shared) { applyEdit(laptop.db, e, laptop.deps); applyEdit(cloud.db, toCloud(e), cloud.deps); }
    const onLaptop = applyEdit(laptop.db, desktop, laptop.deps);
    assert(onLaptop.status === 'applied' && onLaptop.at, `the desktop edit applies on the laptop: ${onLaptop.status}`);
    const phoneOnLaptop = applyEdit(laptop.db, phone, laptop.deps);
    const phoneOnCloud = applyEdit(cloud.db, toCloud(phone), cloud.deps);
    const desktopOnCloud = applyEdit(cloud.db, toCloud({ ...desktop, at: onLaptop.at }), cloud.deps);
    return { laptop: state(laptop), cloud: state(cloud), phoneOnLaptop, phoneOnCloud, desktopOnCloud };
  };
  return { laptop, cloud, run };
}

// Phone clock 10 minutes fast: a phone star, then a desktop unstar made after it in real time.
{
  const { laptop, run } = pair();
  const t = laptop.tracks[0];
  const phoneStar: EditEntry = { at: laptop.at(600), origin: 'phone', body: { type: 'track.star', trackId: t, starred: true } };
  // The laptop already has the star; the cloud too (it came through the cloud).
  const r = run([phoneStar], { at: laptop.at(10), origin: 'desktop', body: { type: 'track.star', trackId: t, starred: false } }, phoneStar);
  assert(r.desktopOnCloud.status === 'applied', `the desktop unstar wins on the cloud too: ${r.desktopOnCloud.status}`);
  assert(r.laptop === r.cloud && r.laptop.includes('"s":0'), `both end unstarred:\n${r.laptop}\n---\n${r.cloud}`);
}

// A desktop add to a gig (which crates the record) against an older phone crate removal.
{
  const { laptop, run } = pair();
  const [t1] = laptop.tracks;
  const shared: EditEntry[] = [
    { at: laptop.at(1), origin: 'phone', body: { type: 'playlist.create', playlistId: 'G', unsortedId: 'GU', name: 'Gig', targetMinutes: 60, rule: null } },
    { at: laptop.at(2), origin: 'phone', body: { type: 'crate.add', playlistId: 'G', releaseId: laptop.release } },
  ];
  const r = run(
    shared,
    { at: laptop.at(200), origin: 'desktop', body: { type: 'entry.add', playlistId: 'G', entryId: 'E1', trackId: t1, sectionId: null } },
    { at: laptop.at(100), origin: 'phone', body: { type: 'crate.remove', playlistId: 'G', releaseId: laptop.release } },
  );
  assert(r.phoneOnLaptop.status === 'stale', `the older removal is stale on the laptop: ${r.phoneOnLaptop.status}`);
  assert(r.phoneOnCloud.status === 'applied' && r.desktopOnCloud.status === 'applied', 'the cloud removes, then re-crates with the add');
  assert(r.laptop === r.cloud && r.laptop.includes('"E1"') && r.laptop.includes('"LP"'), `both keep E1 and the record:\n${r.laptop}\n---\n${r.cloud}`);
}

// Phone clock 10 minutes fast: a phone move inside a section, then the desktop deletes the section.
// Without the laptop's stamp moving past the phone's, the cloud would call the deletion stale.
{
  const { laptop, run } = pair();
  const [t1, t2] = laptop.tracks;
  const shared: EditEntry[] = [
    { at: laptop.at(1), origin: 'phone', body: { type: 'playlist.create', playlistId: 'P', unsortedId: 'PU', name: 'Set', targetMinutes: null, rule: null } },
    { at: laptop.at(2), origin: 'phone', body: { type: 'section.add', playlistId: 'P', sectionId: 'S', name: 'Peak' } },
    { at: laptop.at(3), origin: 'phone', body: { type: 'entry.add', playlistId: 'P', entryId: 'E1', trackId: t1, sectionId: 'S' } },
    { at: laptop.at(4), origin: 'phone', body: { type: 'entry.add', playlistId: 'P', entryId: 'E2', trackId: t2, sectionId: 'S' } },
  ];
  const phoneMove: EditEntry = { at: laptop.at(600), origin: 'phone', body: { type: 'entry.move', playlistId: 'P', entryId: 'E2', sectionId: 'S', index: 0 } };
  const r = run([...shared, phoneMove], { at: laptop.at(20), origin: 'desktop', body: { type: 'section.delete', playlistId: 'P', sectionId: 'S' } }, phoneMove);
  assert(r.desktopOnCloud.status === 'applied', `the deletion applies on the cloud too: ${r.desktopOnCloud.status} ${r.desktopOnCloud.reason}`);
  assert(r.laptop === r.cloud && !r.laptop.includes('"Peak"'), `both lose the section:\n${r.laptop}\n---\n${r.cloud}`);
}

// One device: an older crate removal or section deletion doesn't sweep up a newer entry edit.
{
  const f = makeFixture();
  const [t1, t2] = f.tracks;
  const go = (n: number, body: EditEntry['body']) => applyEdit(f.db, { at: f.at(n), origin: 'phone', body }, f.deps);
  go(1, { type: 'playlist.create', playlistId: 'G', unsortedId: 'GU', name: 'Gig', targetMinutes: 60, rule: null });
  go(2, { type: 'section.add', playlistId: 'G', sectionId: 'S', name: 'Peak' });
  go(3, { type: 'entry.add', playlistId: 'G', entryId: 'E1', trackId: t1, sectionId: 'S' });
  go(4, { type: 'entry.add', playlistId: 'G', entryId: 'E2', trackId: t2, sectionId: 'S' });
  go(300, { type: 'entry.move', playlistId: 'G', entryId: 'E2', sectionId: 'S', index: 0 });
  const before = dump(f.db);
  const logBefore = f.deps.log.journal.length;
  let s = go(200, { type: 'crate.remove', playlistId: 'G', releaseId: f.release }).status;
  assert(s === 'stale', `a crate removal older than a move it would sweep is stale: ${s}`);
  s = go(200, { type: 'section.delete', playlistId: 'G', sectionId: 'S' }).status;
  assert(s === 'stale', `a section deletion older than a move it would carry is stale: ${s}`);
  assert(dump(f.db) === before && f.deps.log.journal.length === logBefore, 'stale removals change nothing and log nothing');
  s = go(400, { type: 'section.delete', playlistId: 'G', sectionId: 'S' }).status;
  assert(s === 'applied', `a newer deletion applies: ${s}`);
  s = go(500, { type: 'crate.remove', playlistId: 'G', releaseId: f.release }).status;
  assert(s === 'applied', `a newer crate removal applies: ${s}`);
}

const after = rowCounts();
assert(after.tracks === counts.tracks && after.releases === counts.releases, 'no track or release row deleted');

console.log('OK: a phone session replays once, newest wins in any order, gone targets are skipped');
