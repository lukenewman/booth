/**
 * After hand-over, exports made before it still list the originals' old
 * paths. Load-bearing claims:
 *  - a sync with a stale Music.app export keeps every track, same ids;
 *  - a sync with a fresh export (listing the copies) keeps them too;
 *  - a stale rekordbox export still lands on the tracks, and its listed path is kept;
 *  - "go back" refuses while handed over.
 * Run: bun verify scripts/verify-handover-sync.ts
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { importRekordbox } from '../src/lib/server/library/rekordbox';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { handOver, originalLocations } from '../src/lib/server/handover/engine';
import { mediaPathKey } from '../src/lib/server/sources/local/date_overlay';
import type { MusicApp } from '../src/lib/server/handover/music';
import { undoRelease } from '../src/lib/server/takeover/undo';
import { TakeoverError } from '../src/lib/server/takeover/engine';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const tmp = mkdtempSync(join(tmpdir(), 'booth-handover-sync-'));
const root = join(tmp, 'Booth'), keptRoot = join(tmp, 'Booth Kept Originals');
const put = (p: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, 'audio'); return p; };
const original = put(join(tmp, 'Music/Media.localized/Music/Artist/Album/01 One.m4a'));
const copy = put(join(root, 'Artist/Album/01 One.m4a'));

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
db.prepare(`INSERT INTO audio_file (id, path, ownership, present) VALUES ('o', ?, 'in_place', 1)`).run(original);
db.prepare(`INSERT INTO audio_file (id, path, ownership, copy_of, present) VALUES ('c', ?, 'booth', 'o', 1)`).run(copy);
const release = { externalId: 'itunes-album:rel', title: 'Album', artist: 'Artist', year: 2020 };
const catalogTrack = (path: string) => ({ catalogId: 'PID0', path, track: { title: 'One', artist: 'Artist', album: 'Album', position: '1', releaseExternalId: 'itunes-album:rel', facets: {} } });
// No fingerprinting or tag reading needed for these fake files.
const deps = { fingerprint: async () => 'fp', readTags: async () => ({ booth: {} }) as never };
async function sync(musicPath: string) {
  const built = await buildLocalResult(db, { catalogs: [{ id: 'music', releases: [release], tracks: [catalogTrack(musicPath)] }], boothFiles: [copy], boothRoot: root, groupIdFor: () => 'itunes-album:rel' }, deps);
  return collate(db, 'local', { tracks: built.tracks, releases: built.releases });
}
await sync(original);
const trackId = (db.prepare(`SELECT id FROM track`).get() as { id: string }).id;
const unit = (db.prepare(`SELECT id FROM release`).get() as { id: string }).id;
const music: MusicApp = { async setLocation() {}, async location() { return copy; } };
await handOver(db, { music }, unit, { root, keptRoot });

// --- 1. a stale Music.app export (old path) keeps the track -------------------------------------
{
  const s = await sync(original);
  const ids = (db.prepare(`SELECT id FROM track`).all() as { id: string }[]).map((r) => r.id);
  assert(s.tracksDeleted === 0 && ids.length === 1 && ids[0] === trackId, `same single track, got ${JSON.stringify(ids)} deleted ${s.tracksDeleted}`);
  // The old path is read as the original: no phantom missing file for it, no second claim on the track.
  const files = (db.prepare(`SELECT path FROM audio_file`).all() as { path: string }[]).map((r) => r.path);
  assert(files.length === 2 && !files.includes(original), `no row for the old path, got ${JSON.stringify(files)}`);
  assert(s.conflicts === 0, `no conflict, got ${JSON.stringify(s.conflictDetails)}`);
  console.log('ok stale Music.app export');
}
// --- 2. a fresh export (listing the copy) keeps it too --------------------------------------
{
  const s = await sync(copy);
  const ids = (db.prepare(`SELECT id FROM track`).all() as { id: string }[]).map((r) => r.id);
  assert(s.tracksDeleted === 0 && ids.length === 1 && ids[0] === trackId, `same single track, got ${JSON.stringify(ids)}`);
  console.log('ok fresh Music.app export');
}
// --- 3. a stale rekordbox export lands on the track, and records what rekordbox lists ----------------
{
  const rb = (path: string) => [{ path, title: 'One', artist: 'Artist', bpm: 122, key: '8A', grid: [], cues: [], rating: null, playCount: 3, dateAdded: null }] as never;
  const r = importRekordbox(db, '/x.xml', rb(original));
  const loc = db.prepare(`SELECT value FROM source_facets WHERE source = 'rekordbox' AND entity_id = ? AND key = 'location'`).get(trackId) as { value: string } | null;
  assert(r.matched === 1 && JSON.parse(loc!.value) === original, `matched by the old path, location kept; got ${JSON.stringify(r)} ${loc?.value}`);
  importRekordbox(db, '/x.xml', rb(copy));
  const loc2 = db.prepare(`SELECT value FROM source_facets WHERE source = 'rekordbox' AND entity_id = ? AND key = 'location'`).get(trackId) as { value: string };
  assert(JSON.parse(loc2.value) === copy, 'after relocating, rekordbox lists the copy');
  console.log('ok rekordbox old and new paths');
}
// --- 3b. a fresh export lists the copy; date-added history is still found by the original's old place (review C1) --
{
  const toOriginal = originalLocations(db);
  assert(toOriginal(copy) === original, `the copy reads as the original's old path, got ${toOriginal(copy)}`);
  assert(toOriginal('/elsewhere/x.m4a') === '/elsewhere/x.m4a', 'anything else is left alone');
  assert(mediaPathKey(encodeURI(toOriginal(copy))) === 'Artist/Album/01 One.m4a', `keys like the original, got ${mediaPathKey(encodeURI(toOriginal(copy)))}`);
  console.log('ok date history keyed by the original');
}

// --- 4. "go back" refuses while handed over -------------------------------------------------------
{
  let err: unknown;
  try { await undoRelease(db, { fingerprint: async () => 'fp' }, unit, { root }); } catch (e) { err = e; }
  assert(err instanceof TakeoverError && /hand it back/i.test(err.message), `refused, got ${err}`);
  assert(db.prepare(`SELECT 1 FROM audio_file WHERE id = 'c'`).get(), 'the copy is still there');
  console.log('ok go back refused');
}

console.log('PASS verify-handover-sync');
