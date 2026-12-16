/**
 * Reading the Music app's library live (BOO-259). Load-bearing claims:
 *  - the helper writes an export-shaped copy into Booth's data folder that
 *    Booth's own readers take: tracks with persistent ids, and playlists;
 *  - with ITUNES_XML_PATH on that copy, a sync reuses one read in the last
 *    few minutes and a fresh read rewrites it; an export someone picked is
 *    read as it is, never rewritten;
 *  - the guard against another library: a copy sharing under half of the
 *    imported Music tracks (once there are 20) counts as another library.
 * Reads the real Music library but writes only into a temporary folder.
 * Needs a Mac with Swift (the helper is built on first use) and a Music library.
 * Run: bun verify scripts/verify-music-live.ts
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const dir = mkdtempSync(join(tmpdir(), 'booth-music-live-'));
process.env.BOOTH_DB_PATH = join(dir, 'booth.db');
delete process.env.BOOTH_MUSIC_HELPER;

const live = await import('../src/lib/server/sources/local/music_live');
const { parseITunesLibrary } = await import('../src/lib/server/sources/local/parse');
const { readMusicPlaylists } = await import('../src/lib/server/sources/local/musicPlaylists');
const { setEnv } = await import('../src/lib/server/env');

try {
  const snapshot = live.liveSnapshotPath();
  assert(snapshot === join(dir, 'music-library.xml'), `copy goes in the data folder, got ${snapshot}`);
  assert(live.musicHelperPath(), 'the helper is there (built on first use)');

  // 1. One read: a copy Booth's readers take.
  const r = await live.readLiveLibrary();
  assert(r.ok, `live read failed: ${!r.ok && r.message}`);
  const lib = parseITunesLibrary(r.path);
  assert(lib.tracks.length > 0, 'copy has tracks with files');
  assert(lib.tracks.every((t) => /^[0-9A-F]{16}$/.test(t.persistentId ?? '')), 'every track has a 16-digit persistent id');
  assert(lib.tracks.every((t) => t.location.startsWith('file:///')), 'every location is a file URL');
  assert(lib.tracks.some((t) => t.size! > 0 && t.totalTimeMs! > 0), 'tracks carry size and length (how Booth tells two entries are one song)');
  assert(lib.generatedAt && Date.now() - Date.parse(lib.generatedAt) < 60_000, 'the copy is stamped now');
  const playlists = readMusicPlaylists(readFileSync(r.path, 'utf8'));
  console.log(`ok: read ${r.trackCount} tracks with files (${lib.tracks.length} with a name and artist), ${playlists.length} playlists`);

  // 2. Live path: each read (past the shared window) rewrites the copy.
  setEnv('ITUNES_XML_PATH', snapshot);
  assert(live.isLiveSnapshot(snapshot), 'the copy counts as live');
  const before = statSync(snapshot).mtimeMs;
  assert((await live.currentMusicXml()) === snapshot && statSync(snapshot).mtimeMs === before, 'a sync reuses a copy read moments ago');
  await Bun.sleep(50);
  const fresh = await live.readLiveLibrary();
  assert(fresh.ok && statSync(snapshot).mtimeMs > before, 'a read asked for fresh rewrites the copy');
  console.log('ok: reading live rewrites the copy, and syncs reuse a recent one');

  // 3. A picked export is read as it is.
  const picked = join(dir, 'Library.xml');
  writeFileSync(picked, readFileSync(snapshot));
  setEnv('ITUNES_XML_PATH', picked);
  const pickedAt = statSync(picked).mtimeMs;
  assert(!live.isLiveSnapshot(picked), 'a picked export is not live');
  assert((await live.currentMusicXml()) === picked && statSync(picked).mtimeMs === pickedAt, 'a picked export is never rewritten');
  console.log('ok: a picked export is read untouched');

  // 4. Another library.
  const db = new Database(':memory:');
  db.run(`CREATE TABLE catalog_entry (catalog TEXT, catalog_id TEXT)`);
  const ids = lib.tracks.slice(0, 40).map((t) => t.persistentId!);
  const fill = (real: number, fake: number) => {
    db.run(`DELETE FROM catalog_entry`);
    for (const id of ids.slice(0, real)) db.run(`INSERT INTO catalog_entry VALUES ('music', ?)`, [id]);
    for (let i = 0; i < fake; i++) db.run(`INSERT INTO catalog_entry VALUES ('music', ?)`, [`FFFFFFFF${String(i).padStart(8, '0')}`]);
    db.run(`INSERT INTO catalog_entry VALUES ('rekordbox', 'X')`);
    return live.overlapWithImported(db, snapshot);
  };
  assert(ids.length === 40, 'need 40 tracks to test the guard');
  let o = fill(40, 0);
  assert(o.imported === 40 && o.matched === 40 && !live.looksLikeAnotherLibrary(o), `same library: ${JSON.stringify(o)}`);
  o = fill(25, 15);
  assert(!live.looksLikeAnotherLibrary(o), `most still there is the same library: ${JSON.stringify(o)}`);
  o = fill(5, 35);
  assert(o.matched === 5 && live.looksLikeAnotherLibrary(o), `few left is another library: ${JSON.stringify(o)}`);
  o = fill(0, 10);
  assert(!live.looksLikeAnotherLibrary(o), 'too few imported to judge');
  o = fill(0, 0);
  assert(!live.looksLikeAnotherLibrary(o), 'nothing imported yet is never another library');
  console.log('ok: another library is caught, the same one passes');
  console.log('PASS');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
