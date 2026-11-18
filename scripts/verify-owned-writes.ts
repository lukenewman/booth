/**
 * Edits written into managed copies (migration step 6b). Load-bearing claims:
 *  - a burst of edits to one track is one rewrite holding the latest state;
 *  - only copies Booth owns, inside Booth's folder, in a format it can tag,
 *    are ever written: an original, a copy outside the folder and a WAV are
 *    skipped and left byte-for-byte as they were;
 *  - a write waits for a sync holding the library lock;
 *  - a failing write is retried, then dropped with its reason;
 *  - after a write the file-list row matches the file, audio unchanged;
 *  - copies missing their release key are queued for one.
 * Real audio files (ffmpeg tones) in temp dirs; an in-memory database.
 *
 * Run: bun verify scripts/verify-owned-writes.ts
 */
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { setTrackStar, setTrackNote } from '../src/lib/server/library/annotations';
import { withLibraryLock } from '../src/lib/server/library/lock';
import { writeTags } from '../src/lib/server/library/tag_writer';
import { readTags } from '../src/lib/server/library/tags';
import { whenFolderReturns, fileWriteStatus, flushOwnedWrites, queueOwnedWrite, queueStaleCopies, refreshFileRow } from '../src/lib/server/library/ownedWrites';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const tmp = mkdtempSync(join(tmpdir(), 'booth-owned-writes-'));
const root = join(tmp, 'Booth');
async function tone(path: string, codec: string): Promise<string> {
  mkdirSync(dirname(path), { recursive: true });
  const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', codec, path], { stderr: 'pipe' });
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
  return path;
}
const sha = async (path: string) => { const h = new Bun.CryptoHasher('sha256'); h.update(await Bun.file(path).arrayBuffer()); return h.digest('hex'); };

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

// One release, four tracks, each on a different kind of file.
const files = {
  copy: await tone(join(root, 'Artist/Album/01 One.mp3'), 'libmp3lame'),
  original: await tone(join(tmp, 'Music/02 Two.mp3'), 'libmp3lame'),
  outside: await tone(join(tmp, 'Elsewhere/03 Three.mp3'), 'libmp3lame'),
  wav: await tone(join(root, 'Artist/Album/04 Four.wav'), 'pcm_s16le'),
};
const kinds: [keyof typeof files, string, 'booth' | 'in_place'][] = [['copy', 'One', 'booth'], ['original', 'Two', 'in_place'], ['outside', 'Three', 'booth'], ['wav', 'Four', 'booth']];
for (const [k, , own] of kinds) {
  db.prepare(`INSERT INTO audio_file (id, path, ownership, fingerprint, tags, present) VALUES (?, ?, ?, ?, ?, 1)`)
    .run(`f-${k}`, files[k], own, await audioFingerprint(files[k]), JSON.stringify(await readTags(files[k])));
}
// The copies name an original, as a takeover leaves them.
db.prepare(`INSERT INTO audio_file (id, path, ownership, present) VALUES ('f-orig-of-copy', ?, 'in_place', 1)`).run(join(tmp, 'Music/01 One.mp3'));
db.prepare(`UPDATE audio_file SET copy_of = 'f-orig-of-copy' WHERE ownership = 'booth'`).run();
collate(db, 'local', {
  releases: [{ externalId: 'itunes-album:rel', title: 'Album', artist: 'Artist', year: 2021 }],
  tracks: kinds.map(([k, title], i) => ({ externalId: `f-${k}`, durableId: true, title, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: files[k], releaseExternalId: 'itunes-album:rel' })),
});
const idOf = (title: string) => (db.prepare(`SELECT id FROM track WHERE title = ?`).get(title) as { id: string }).id;
const deps = { writeTags, readTags, root };
const pending = () => (db.prepare(`SELECT COUNT(*) AS n FROM owned_write`).get() as { n: number }).n;

// --- 1. a burst of edits is one rewrite with the latest state ---------------------------------
{
  const id = idOf('One');
  let writes = 0;
  const counting = { ...deps, writeTags: (async (...a: Parameters<typeof writeTags>) => { writes++; return writeTags(...a); }) as typeof writeTags };
  setTrackStar(db, id, true); queueOwnedWrite(db, [id]);
  setTrackStar(db, id, false); queueOwnedWrite(db, [id]);
  setTrackStar(db, id, true); setTrackNote(db, id, 'opener'); queueOwnedWrite(db, [id]);
  const r = await flushOwnedWrites(db, counting);
  const tags = await readTags(files.copy);
  assert(writes === 1 && r.written === 1, `one rewrite, got ${writes} (${JSON.stringify(r)})`);
  assert(tags.booth.STARRED === '1' && tags.comment === 'opener' && tags.booth.RELEASE_KEY === 'itunes-album:rel', `the latest state is in the file, got ${JSON.stringify(tags)}`);
  assert(pending() === 0, 'nothing left queued');
  console.log('ok one rewrite');
}

// --- 2-4. only Booth's own writable copies inside its folder are written -----------------------
{
  const before = { original: await sha(files.original), outside: await sha(files.outside), wav: await sha(files.wav) };
  queueOwnedWrite(db, [idOf('Two'), idOf('Three'), idOf('Four')]);
  const r = await flushOwnedWrites(db, deps);
  assert(r.written === 0 && r.skipped === 3 && r.failed.length === 0, `three skipped, got ${JSON.stringify(r)}`);
  assert((await sha(files.original)) === before.original, 'the original is untouched');
  assert((await sha(files.outside)) === before.outside, 'a copy outside Booth’s folder is untouched');
  assert((await sha(files.wav)) === before.wav, 'a WAV is untouched');
  assert(pending() === 0, 'skipped rows are cleared');
  console.log('ok only managed copies');
}

// --- 5. a write waits for a sync holding the lock -----------------------------------------------
{
  const order: string[] = [];
  let release!: () => void;
  const held = withLibraryLock(() => new Promise<void>((res) => { release = () => { order.push('sync-end'); res(); }; }));
  queueOwnedWrite(db, [idOf('One')]);
  const counting = { ...deps, writeTags: (async (...a: Parameters<typeof writeTags>) => { order.push('write'); return writeTags(...a); }) as typeof writeTags };
  const flushing = flushOwnedWrites(db, counting);
  await Bun.sleep(50);
  release();
  await Promise.all([held, flushing]);
  assert(JSON.stringify(order) === JSON.stringify(['sync-end', 'write']), `the write waits for the sync, got ${JSON.stringify(order)}`);
  console.log('ok waits for sync');
}

// --- 6. a failing write is retried, then dropped with its reason --------------------------------
{
  const id = idOf('One');
  const failing = { ...deps, writeTags: (async () => { throw new Error('disk said no'); }) as unknown as typeof writeTags };
  queueOwnedWrite(db, [id]);
  let r = await flushOwnedWrites(db, failing);
  const row = db.prepare(`SELECT attempts, last_error FROM owned_write WHERE track_id = ?`).get(id) as { attempts: number; last_error: string } | null;
  assert(r.failed.length === 0 && row?.attempts === 1 && row.last_error.includes('disk said no'), `kept for a retry, got ${JSON.stringify(row)}`);
  for (let i = 0; i < 4; i++) r = await flushOwnedWrites(db, failing);
  assert(r.failed.length === 1 && r.failed[0].error.includes('disk said no') && pending() === 0, `dropped after five tries with the reason, got ${JSON.stringify(r)}`);
  console.log('ok retries');
}

// --- 7. the file-list row matches the file after a write; audio unchanged -----------------------
{
  const id = idOf('One');
  const fp = await audioFingerprint(files.copy);
  setTrackNote(db, id, 'closer');
  queueOwnedWrite(db, [id]);
  await flushOwnedWrites(db, deps);
  const row = db.prepare(`SELECT size, mtime_ms, tags, fingerprint FROM audio_file WHERE id = 'f-copy'`).get() as { size: number; mtime_ms: number; tags: string; fingerprint: string };
  const st = statSync(files.copy);
  assert(row.size === st.size && row.mtime_ms === Math.floor(st.mtimeMs), `size and time recorded, got ${JSON.stringify(row)} vs ${st.size}/${st.mtimeMs}`);
  assert(JSON.parse(row.tags).comment === 'closer', 'the cached tags are the new ones');
  assert((await audioFingerprint(files.copy)) === fp && row.fingerprint === fp, 'the audio is unchanged');
  console.log('ok file row');
}

// --- 8. copies whose tags disagree with Booth (no release key yet, a cut-off tempo) are queued -----
{
  // The copy has its key now (written above); a second copy without one is queued, the first isn't.
  const bare = join(root, 'Artist/Album/05 Five.mp3');
  copyFileSync(files.original, bare);
  await writeTags(bare, { dateAdded: '2020-01-01T00:00:00.000Z' }); // Booth's tags, as 6a wrote them: no release key
  db.prepare(`INSERT INTO audio_file (id, path, ownership, copy_of, tags, present) VALUES ('f-bare', ?, 'booth', 'f-original', ?, 1)`).run(bare, JSON.stringify(await readTags(bare)));
  collate(db, 'local', {
    releases: [{ externalId: 'itunes-album:rel', title: 'Album', artist: 'Artist', year: 2021 }],
    tracks: [...kinds.map(([k, title], i) => ({ externalId: `f-${k}`, durableId: true, title, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: files[k], releaseExternalId: 'itunes-album:rel' })),
      { externalId: 'f-bare', durableId: true, title: 'Five', artist: 'Artist', album: 'Album', position: '5', filePath: bare, releaseExternalId: 'itunes-album:rel' }],
  });
  let n = queueStaleCopies(db);
  let queued = (db.prepare(`SELECT track_id FROM owned_write`).all() as { track_id: string }[]).map((r) => r.track_id);
  assert(queued.includes(idOf('Five')) && !queued.includes(idOf('One')), `only the copy without a key is queued, got ${n}: ${JSON.stringify(queued)}`);
  db.prepare(`DELETE FROM owned_write`).run();
  // One's file says 122 where Booth shows rekordbox's 122.6.
  db.prepare(`INSERT OR REPLACE INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'bpm', '122.6')`).run(idOf('One'));
  db.prepare(`UPDATE audio_file SET tags = json_set(tags, '$.bpm', 122) WHERE id = 'f-copy'`).run();
  n = queueStaleCopies(db);
  queued = (db.prepare(`SELECT track_id FROM owned_write`).all() as { track_id: string }[]).map((r) => r.track_id);
  assert(queued.includes(idOf('One')), `a copy whose tempo disagrees is queued, got ${n}: ${JSON.stringify(queued)}`);
  console.log('ok stale copies queued');
}

// --- 9. an edit made while its file is being written isn't lost ----------------------------------
{
  const id = idOf('One');
  setTrackNote(db, id, 'first'); queueOwnedWrite(db, [id]);
  const racing = { ...deps, writeTags: (async (...a: Parameters<typeof writeTags>) => {
    const r = await writeTags(...a);
    await Bun.sleep(5);
    setTrackNote(db, id, 'second'); queueOwnedWrite(db, [id]); // the edit lands mid-write
    return r;
  }) as typeof writeTags };
  await flushOwnedWrites(db, racing);
  assert(pending() === 1, `the later edit stays queued, got ${pending()}`);
  await flushOwnedWrites(db, deps);
  assert((await readTags(files.copy)).comment === 'second', 'and is written');
  console.log('ok edit during a write');
}

// --- 10. a cleared note with nothing to restore counts as out of date if the file still has one -----
{
  const { tagDifferences } = await import('../src/lib/server/takeover/rebuild');
  const d = tagDifferences({ starred: false }, { comment: 'leftover', booth: { STARRED: '' } } as never);
  assert(d.some((x) => x.field === 'comment'), `a leftover comment is a difference, got ${JSON.stringify(d)}`);
  console.log('ok leftover comment noticed');
}

// --- 11. an edit writes the edit, never names: a Discogs sync's year or artist stays out of the file ----
{
  const id = idOf('One');
  const before = await readTags(files.copy);
  // What a Discogs sync does to a paired release: its pressing year and its spelling of the artist.
  db.prepare(`UPDATE release SET year = 1999 WHERE id = (SELECT release_id FROM track WHERE id = ?)`).run(id);
  db.prepare(`UPDATE track SET title = 'One (Discogs)' WHERE id = ?`).run(id);
  setTrackNote(db, id, 'after discogs'); queueOwnedWrite(db, [id]);
  await flushOwnedWrites(db, deps);
  const t = await readTags(files.copy);
  assert(t.comment === 'after discogs', 'the edit is written');
  assert(t.year === before.year && t.title === before.title, `names untouched, got year ${t.year} title ${t.title} (was ${before.year} ${before.title})`);
  db.prepare(`DELETE FROM owned_write`).run();
  queueStaleCopies(db);
  assert(!db.prepare(`SELECT 1 FROM owned_write WHERE track_id = ?`).get(id), 'and a name difference alone isn\'t "out of date"');
  console.log('ok edits never write names');
}

// --- 12. a file Booth filed itself (the drop folder) gets its own comment back when a note is cleared ---
{
  const { factsForTrack } = await import('../src/lib/server/takeover/engine');
  db.prepare(`UPDATE audio_file SET copy_of = NULL, tags = json_set(tags, '$.comment', 'my note', '$.booth.ORIGINAL_COMMENT', 'Visit https://x.bandcamp.com') WHERE id = 'f-copy'`).run();
  const f = factsForTrack(db, idOf('One (Discogs)'));
  assert(f.restoreComment === 'Visit https://x.bandcamp.com', `the arrival comment is what comes back, got ${f.restoreComment}`);
  db.prepare(`UPDATE audio_file SET copy_of = 'f-orig-of-copy' WHERE id = 'f-copy'`).run();
  console.log('ok dropped file comment');
}

// --- 13. a copy wrongly labelled a download is fixed at the next start, and stays fixed (2026-11-18) --
{
  db.prepare(`DELETE FROM owned_write`).run();
  queueStaleCopies(db); await flushOwnedWrites(db, deps); // anything left from the cases above
  await writeTags(files.copy, { origin: 'download' }); // Booth knows no origin for it
  await refreshFileRow(db, 'f-copy', files.copy, readTags);
  assert(queueStaleCopies(db) === 1, 'out of date');
  await flushOwnedWrites(db, deps);
  assert((await readTags(files.copy)).booth.ORIGIN === undefined, 'the false label is gone from the file');
  assert(queueStaleCopies(db) === 0, 'and the next start finds nothing to do');
  console.log('ok false origin fixed once');
}

// --- 14. one status for every write: what's waiting, and what couldn't be saved (2026-11-18) -------
{
  db.prepare(`DELETE FROM owned_write`).run();
  let st = fileWriteStatus(db, []);
  assert(st.pending === 0 && st.failed.length === 0, `nothing waiting, got ${JSON.stringify(st)}`);
  setTrackNote(db, idOf('One (Discogs)'), 'status'); queueOwnedWrite(db, [idOf('One (Discogs)'), idOf('Two')]);
  st = fileWriteStatus(db, []);
  assert(st.pending === 2 && st.failed.length === 0, `two waiting, got ${JSON.stringify(st)}`);
  const failing = { ...deps, writeTags: (async () => { throw new Error('disk said no'); }) as unknown as typeof writeTags };
  await flushOwnedWrites(db, failing);
  st = fileWriteStatus(db, [{ trackId: idOf('Three'), error: 'gave up earlier' }]);
  const titles = st.failed.map((f) => f.title).sort();
  assert(st.pending === 1 && JSON.stringify(titles) === JSON.stringify(['One (Discogs)', 'Three']) && st.failed.every((f) => f.error), `a failed write and a given-up one named, the skipped one (an original) gone; got ${JSON.stringify(st)}`);
  await flushOwnedWrites(db, deps);
  st = fileWriteStatus(db, []);
  assert(st.pending === 0 && st.failed.length === 0, `saved, got ${JSON.stringify(st)}`);
  console.log('ok file write status');
}

// --- 15. Booth's folder unplugged: edits wait without using up their tries, and go in when it's back (BOO-118) --
{
  db.prepare(`DELETE FROM owned_write`).run();
  const id = idOf('One (Discogs)');
  setTrackNote(db, id, 'while unplugged'); queueOwnedWrite(db, [id]);
  let r = await flushOwnedWrites(db, { ...deps, root: join(tmp, 'Unplugged') });
  const row = db.prepare(`SELECT attempts FROM owned_write WHERE track_id = ?`).get(id) as { attempts: number } | null;
  assert(r.offline === true && r.written === 0 && r.failed.length === 0 && row?.attempts === 0, `waits, no try used; got ${JSON.stringify(r)} ${JSON.stringify(row)}`);
  r = await flushOwnedWrites(db, deps);
  assert(!r.offline && r.written === 1 && pending() === 0 && (await readTags(files.copy)).comment === 'while unplugged', `written once it's back; got ${JSON.stringify(r)}`);
  // Only Booth's own copies wait: an edit to a file read in place is dropped as before, folder or no folder.
  queueOwnedWrite(db, [idOf('Two')]);
  r = await flushOwnedWrites(db, { ...deps, root: join(tmp, 'Unplugged') });
  assert(!r.offline && r.skipped === 1 && pending() === 0, `nothing of Booth's waiting: nothing waits; got ${JSON.stringify(r)}`);
  console.log('ok waits for the folder');
  // Plugging the drive back in is noticed without a restart.
  const later = join(tmp, 'Plugged-in-later');
  let back = 0;
  whenFolderReturns(later, () => { back++; }, 20);
  await Bun.sleep(80);
  assert(back === 0, 'nothing while it is away');
  mkdirSync(later);
  await Bun.sleep(80);
  assert(back === 1, `noticed once when it returns, got ${back}`);
  whenFolderReturns(later, () => { back++; }, 20);
  await Bun.sleep(40);
  assert(back === 2, 'already there: straight away');
  console.log('ok notices the folder coming back');
}

console.log('PASS verify-owned-writes');
process.exit(0);
