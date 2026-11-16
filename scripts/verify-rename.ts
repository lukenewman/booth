/**
 * Renaming a managed release or track (migration step 6b, BOO-100). Load-bearing claims:
 *  - a rename goes into every copy's tags and the database; files don't move;
 *  - a sync afterwards keeps the same release under the new name;
 *  - if the database update never happened (a crash after the file writes),
 *    a sync still lands on the same release, renamed, with its star, vetted
 *    flag and crate row: the release key holds it;
 *  - a linked release, a release with a WAV, a clash with another local release
 *    and a failed write are all refused with nothing changed;
 *  - a clash with a Discogs-only copy of the same record merges them, as BOO-98 did;
 *  - renaming a track changes its title and artist, not its release or position.
 * Real audio files (ffmpeg tones) in temp dirs; an in-memory database.
 *
 * Run: bun verify scripts/verify-rename.ts
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { addRelease, createPlaylist } from '../src/lib/server/library/playlists';
import { writeTags } from '../src/lib/server/library/tag_writer';
import { readTags } from '../src/lib/server/library/tags';
import { renameInDatabase, renameRelease, renameTrack, RenameRefused } from '../src/lib/server/library/rename';
import { flushOwnedWrites } from '../src/lib/server/library/ownedWrites';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { listAudioFiles } from '../src/lib/server/sources/local/ingest';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';
import { createTakeoverRun, factsForTrack, runTakeover } from '../src/lib/server/takeover/engine';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const tmp = mkdtempSync(join(tmpdir(), 'booth-rename-'));
const booth = join(tmp, 'Booth');
mkdirSync(booth, { recursive: true });
async function tone(rel: string, codec: string, meta: Record<string, string | number>): Promise<string> {
  const path = join(tmp, rel);
  mkdirSync(dirname(path), { recursive: true });
  const args = Object.entries(meta).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
  const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${300 + Math.floor(Math.random() * 500)}:duration=1`, '-c:a', codec, ...args, path], { stderr: 'pipe' });
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
  return path;
}
const sha = async (path: string) => { const h = new Bun.CryptoHasher('sha256'); h.update(await Bun.file(path).arrayBuffer()); return h.digest('hex'); };

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

// Music.app's listing: four albums.
type Listed = { pid: string; path: string; title: string; artist: string; album: string; year: number; no: number };
const listed: Listed[] = [];
async function album(artist: string, name: string, year: number, titles: string[], ext = 'mp3') {
  for (const [i, title] of titles.entries()) {
    const path = await tone(`Music/${artist}/${name}/${i + 1} ${title}.${ext}`, ext === 'wav' ? 'pcm_s16le' : 'libmp3lame', { title, artist, album: name, date: year, track: i + 1 });
    listed.push({ pid: `${artist}-${name}-${i}`, path, title, artist, album: name, year, no: i + 1 });
  }
}
await album('Artist', 'Album', 2021, ['One', 'Two', 'Three']);
await album('Artist', 'Linked', 2019, ['Stay']);
await album('Artist', 'Waves', 2018, ['Wav'], 'wav');
await album('Artist2', 'Other', 2020, ['Else']);
await album('Artist3', 'Pair', 2017, ['P one', 'P two']);

async function sync() {
  const groups = new Map<string, Listed[]>();
  for (const t of listed) { const id = releaseIdForTags({ album: t.album, artist: t.artist, year: t.year })!; groups.set(id, [...(groups.get(id) ?? []), t]); }
  const built = await buildLocalResult(db, {
    catalogs: [{
      id: 'music',
      releases: [...groups].map(([externalId, ts]) => ({ externalId, title: ts[0].album, artist: ts[0].artist, year: ts[0].year })),
      tracks: listed.map((t) => ({ catalogId: t.pid, path: t.path, track: { title: t.title, artist: t.artist, album: t.album, position: String(t.no), releaseExternalId: releaseIdForTags({ album: t.album, artist: t.artist, year: t.year }), facets: {} } })),
    }],
    boothFiles: listAudioFiles(booth),
    boothRoot: booth,
    groupIdFor: releaseIdForTags,
  }, { fingerprint: audioFingerprint, readTags });
  return collate(db, 'local', { tracks: built.tracks, releases: built.releases });
}
const relId = (title: string) => (db.prepare(`SELECT id FROM release WHERE title = ?`).get(title) as { id: string } | null)?.id;
const trackRow = (title: string) => db.prepare(`SELECT t.id, t.title, a.name AS artist, t.position, t.release_id FROM track t JOIN artist a ON a.id = t.artist_id WHERE t.title = ?`).get(title) as { id: string; title: string; artist: string; position: string; release_id: string } | null;
const copyPaths = (releaseId: string) => (db.prepare(
  `SELECT f.path FROM track t JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
     JOIN audio_file f ON f.id = sl.external_id WHERE t.release_id = ? ORDER BY t.position`,
).all(releaseId) as { path: string }[]).map((r) => r.path);
const takeoverDeps = { writeTags, readTags, fingerprint: audioFingerprint, freeBytes: (d: string) => { const s = statfsSync(d); return Number(s.bavail) * Number(s.bsize); } };
const deps = { writeTags, readTags, root: booth };

await sync();
for (const name of ['Album', 'Waves', 'Other', 'Pair']) {
  const r = await runTakeover(db, takeoverDeps, createTakeoverRun(db, [relId(name)!]), { root: booth });
  assert(r.done === 1, `scenario: ${name} managed, got ${JSON.stringify(r)}`);
}
await sync();
const album1 = relId('Album')!;
db.prepare(`UPDATE track SET starred_at = '2026-01-01' WHERE id = ?`).run(trackRow('One')!.id);
db.prepare(`UPDATE release SET vetted_at = '2026-01-02' WHERE id = ?`).run(album1);
const gig = createPlaylist(db, 'Gig', 60);
addRelease(db, gig.id, album1);
const keptFacts = () => JSON.stringify([
  (db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(trackRow('One')?.id ?? trackRow('One (Edit)')?.id) as { starred_at: string } | null)?.starred_at,
  (db.prepare(`SELECT vetted_at FROM release WHERE id = ?`).get(album1) as { vetted_at: string }).vetted_at,
  !!db.prepare(`SELECT 1 FROM playlist_release WHERE playlist_id = ? AND release_id = ?`).get(gig.id, album1),
]);
const facts0 = keptFacts();

// --- 1. a rename goes into every copy and the database; the files stay put -------------------
{
  const paths = copyPaths(album1);
  await renameRelease(db, deps, album1, { title: 'New', artist: 'New Artist', year: 2020 });
  for (const p of paths) {
    const t = await readTags(p);
    assert(t.album === 'New' && t.albumArtist === 'New Artist' && t.year === 2020, `the copy says the new name, got ${JSON.stringify(t)}`);
  }
  assert(JSON.stringify(copyPaths(album1)) === JSON.stringify(paths), 'no file moved');
  const r = db.prepare(`SELECT r.title, a.name AS artist, r.year FROM release r JOIN artist a ON a.id = r.artist_id WHERE r.id = ?`).get(album1) as { title: string; artist: string; year: number };
  assert(r.title === 'New' && r.artist === 'New Artist' && r.year === 2020, `the release row is renamed, got ${JSON.stringify(r)}`);
  console.log('ok rename written');
}

// --- 2. a sync afterwards keeps it ----------------------------------------------------------
{
  const c = await sync();
  assert(c.tracksDeleted === 0 && relId('New') === album1 && keptFacts() === facts0, `same release, still called New, facts kept; got ${relId('New')} ${keptFacts()}`);
  console.log('ok survives a sync');
}

// --- 3. files written, database never updated (a crash): the sync lands on the same release ----
{
  for (const p of copyPaths(album1)) {
    const id = (db.prepare(`SELECT sl.entity_id AS id FROM audio_file f JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id WHERE f.path = ?`).get(p) as { id: string }).id;
    const f = factsForTrack(db, id);
    await writeTags(p, { ...f, names: { ...f.names!, album: 'Crashed', albumArtist: 'New Artist', year: 2020 } });
  }
  const c = await sync();
  assert(c.tracksDeleted === 0 && relId('Crashed') === album1, `the same release, renamed by its files, got ${relId('Crashed')} (releases: ${JSON.stringify(db.prepare('SELECT id, title FROM release').all())})`);
  assert(keptFacts() === facts0, `star, vetted and crate kept, got ${keptFacts()}`);
  await renameRelease(db, deps, album1, { title: 'New', artist: 'New Artist', year: 2020 });
  console.log('ok crash-safe');
}

// --- 4-5. linked, or holding a WAV: refused, nothing changed ------------------------------------
for (const [name, why] of [['Linked', 'manage'], ['Waves', 'WAV']] as const) {
  const id = relId(name)!;
  const before = await Promise.all(copyPaths(id).map(sha));
  let refused: unknown = null;
  try { await renameRelease(db, deps, id, { title: 'Nope', artist: 'Artist', year: 2000 }); } catch (e) { refused = e; }
  assert(refused instanceof RenameRefused && refused.message.includes(why), `${name}: refused (${why}), got ${refused}`);
  assert(JSON.stringify(await Promise.all(copyPaths(id).map(sha))) === JSON.stringify(before) && relId(name) === id, `${name}: nothing changed`);
}
console.log('ok refusals');

// --- 6. a clash with a Discogs-only copy of the record merges them ------------------------------
{
  collate(db, 'discogs', {
    releases: [{ externalId: 'd-1', title: 'Discogs Name', artist: 'New Artist', year: 2020 }],
    tracks: [{ externalId: 'dt-1', title: 'One', artist: 'New Artist', position: '1', releaseExternalId: 'd-1' }],
  });
  const discogsId = relId('Discogs Name')!;
  const dTrack = (db.prepare(`SELECT id FROM track WHERE release_id = ?`).get(discogsId) as { id: string }).id;
  db.prepare(`UPDATE track SET note = 'from discogs' WHERE id = ?`).run(dTrack);
  const r = await renameRelease(db, deps, album1, { title: 'Discogs Name', artist: 'New Artist', year: 2020 });
  assert(r.releaseId === album1 && r.mergedId === discogsId, `merged into the managed release, got ${JSON.stringify(r)}`);
  assert(!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(discogsId), 'the Discogs-only copy is gone');
  assert(db.prepare(`SELECT 1 FROM source_link WHERE source = 'discogs' AND entity_kind = 'release' AND entity_id = ?`).get(album1), 'its Discogs link moved over');
  const one = db.prepare(`SELECT note FROM track WHERE release_id = ? AND CAST(position AS INTEGER) = 1`).get(album1) as { note: string | null };
  assert(one.note === 'from discogs', `the Discogs track's note moved to the local track, got ${JSON.stringify(one)}`);
  await flushOwnedWrites(db, deps);
  assert((await readTags(copyPaths(album1)[0])).comment === 'from discogs', 'the note the merge brought in is written into the copy');
  const c = await sync();
  assert(c.tracksDeleted === 0 && relId('Discogs Name') === album1, 'a sync keeps the merge');
  console.log('ok merge');
}

// --- 7. a clash with another local release: refused, nothing changed ----------------------------
{
  const before = await Promise.all(copyPaths(album1).map(sha));
  let refused: unknown = null;
  try { await renameRelease(db, deps, album1, { title: 'Other', artist: 'Artist2', year: 2020 }); } catch (e) { refused = e; }
  assert(refused instanceof RenameRefused, `refused, got ${refused}`);
  assert(JSON.stringify(await Promise.all(copyPaths(album1).map(sha))) === JSON.stringify(before), 'files unchanged');
  console.log('ok local clash refused');
}

// --- 8. a write failing partway: the written files get their old names back --------------------
{
  const paths = copyPaths(album1);
  const before = await Promise.all(paths.map(async (p) => (await readTags(p)).album));
  let calls = 0;
  const flaky = { ...deps, writeTags: (async (...a: Parameters<typeof writeTags>) => { calls++; if (calls === 2) throw new Error('disk said no'); return writeTags(...a); }) as typeof writeTags };
  let refused: unknown = null;
  try { await renameRelease(db, flaky, album1, { title: 'Half', artist: 'New Artist', year: 2020 }); } catch (e) { refused = e; }
  assert(refused instanceof RenameRefused && refused.message.includes('disk said no'), `refused with the reason, got ${refused}`);
  const after = await Promise.all(paths.map(async (p) => (await readTags(p)).album));
  assert(JSON.stringify(after) === JSON.stringify(before), `old names back in every file, got ${JSON.stringify(after)} want ${JSON.stringify(before)}`);
  assert(relId('Discogs Name') === album1, 'the database is unchanged');
  console.log('ok failed write reversed');
}

// --- 9. renaming a track -------------------------------------------------------------------------
{
  const two = trackRow('Two')!;
  const yearBefore = (await readTags(copyPaths(album1)[1])).year;
  db.prepare(`UPDATE release SET year = 1999 WHERE id = ?`).run(album1); // a Discogs sync's pressing year
  await renameTrack(db, deps, two.id, { title: 'Two (Edit)', artist: 'Guest' });
  assert((await readTags(copyPaths(album1)[1])).year === yearBefore, 'a track rename leaves the file\'s other names alone');
  db.prepare(`UPDATE release SET year = ? WHERE id = ?`).run(yearBefore ?? null, album1);
  const t = trackRow('Two (Edit)');
  assert(t && t.artist === 'Guest' && t.release_id === two.release_id && t.position === two.position, `renamed, same release and position, got ${JSON.stringify(t)}`);
  const path = copyPaths(album1)[1];
  const tags = await readTags(path);
  assert(tags.title === 'Two (Edit)' && tags.artist === 'Guest', `the copy says so, got ${JSON.stringify(tags)}`);
  const c = await sync();
  assert(c.tracksDeleted === 0 && trackRow('Two (Edit)')?.id === two.id, 'a sync keeps it');
  console.log('ok track rename');
}

// --- 10. going back lists the names it undoes, then undoes them ---------------------------------
{
  const { undoPreview, undoRelease } = await import('../src/lib/server/takeover/undo');
  const other = relId('Other')!;
  const else1 = trackRow('Else')!;
  db.prepare(`UPDATE track SET starred_at = '2026-02-02' WHERE id = ?`).run(else1.id);
  await renameRelease(db, deps, other, { title: 'Other (Remaster)', artist: 'Artist2', year: 2020 });
  await renameTrack(db, deps, else1.id, { title: 'Else (Edit)', artist: 'Artist2' });
  // The original file spells the artist differently from Music.app (as Coda EP's does in the real
  // library): going back shows Music.app's spelling, so that's no loss.
  db.prepare(`UPDATE audio_file SET tags = json_set(tags, '$.artist', 'Somebody Else', '$.albumArtist', 'Somebody Else') WHERE id IN (SELECT copy_of FROM audio_file WHERE copy_of IS NOT NULL)`).run();
  const lost = undoPreview(db, other).lost;
  assert(JSON.stringify(lost) === JSON.stringify(['album “Other (Remaster)” → “Other”', '“Else (Edit)” → “Else”']), `lists the renames, got ${JSON.stringify(lost)}`);
  await undoRelease(db, { fingerprint: audioFingerprint }, other, { root: booth });
  const c = await sync();
  assert(c.tracksDeleted === 0 && relId('Other') === other && trackRow('Else')?.id === else1.id, `back to the old names, same ids; got ${relId('Other')} ${JSON.stringify(trackRow('Else'))}`);
  assert((db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(else1.id) as { starred_at: string }).starred_at === '2026-02-02', 'the star stays');
  console.log('ok going back lists and undoes renames');
}

// --- 11. a merge the library refuses changes nothing, files included; a crash after the library's
//         part leaves one release, not two ----------------------------------------------------------
{
  const pair = relId('Pair')!;
  collate(db, 'discogs', {
    releases: [{ externalId: 'd-2', title: 'Pair Name', artist: 'Artist3', year: 2017 }],
    tracks: [{ externalId: 'dt-2', title: 'P one', artist: 'Artist3', position: '1', releaseExternalId: 'd-2' }],
  });
  const discogsPair = relId('Pair Name')!;
  const dTrack = (db.prepare(`SELECT id FROM track WHERE release_id = ?`).get(discogsPair) as { id: string }).id;
  const pOne = trackRow('P one')!;
  db.prepare(`UPDATE track SET note = 'discogs note' WHERE id = ?`).run(dTrack);
  db.prepare(`UPDATE track SET note = 'local note' WHERE id = ?`).run(pOne.id);
  db.prepare(`UPDATE release SET vetted_at = '2026-04-04' WHERE id = ?`).run(pair);
  addRelease(db, gig.id, pair);
  const files = await Promise.all(copyPaths(pair).map(sha));
  let refused: unknown = null;
  try { await renameRelease(db, deps, pair, { title: 'Pair Name', artist: 'Artist3', year: 2017 }); } catch (e) { refused = e; }
  assert(refused instanceof RenameRefused && refused.message.includes('note'), `refused over the notes, got ${refused}`);
  assert(JSON.stringify(await Promise.all(copyPaths(pair).map(sha))) === JSON.stringify(files), 'no file was written');
  let c = await sync();
  const pairTracks = () => (db.prepare(`SELECT COUNT(*) AS n FROM track WHERE release_id = ?`).get(pair) as { n: number }).n;
  assert(c.tracksDeleted === 0 && relId('Pair') === pair && pairTracks() === 2, `still one release with its two tracks, got ${relId('Pair')} ${pairTracks()}`);

  // The library's half of a merge done, the files never written (the process died in between).
  db.prepare(`UPDATE track SET note = NULL WHERE id = ?`).run(pOne.id);
  renameInDatabase(db, pair, { title: 'Pair Name', artist: 'Artist3', year: 2017 }, discogsPair);
  c = await sync();
  const releases = (db.prepare(`SELECT id FROM release WHERE id IN (?, ?)`).all(pair, discogsPair) as { id: string }[]).map((r) => r.id);
  assert(c.tracksDeleted === 0 && JSON.stringify(releases) === JSON.stringify([pair]), `one release left, the managed one, got ${JSON.stringify(releases)}`);
  assert(pairTracks() === 2, `its two tracks, no duplicate, got ${pairTracks()}`);
  assert((db.prepare(`SELECT vetted_at FROM release WHERE id = ?`).get(pair) as { vetted_at: string }).vetted_at === '2026-04-04', 'vetted kept');
  assert(db.prepare(`SELECT 1 FROM playlist_release WHERE playlist_id = ? AND release_id = ?`).get(gig.id, pair), 'crate kept');
  assert(db.prepare(`SELECT 1 FROM source_link WHERE source = 'discogs' AND entity_kind = 'release' AND entity_id = ?`).get(pair), 'the Discogs pairing kept');
  console.log('ok refused merge and crashed merge');
}

console.log('PASS verify-rename');
process.exit(0);
