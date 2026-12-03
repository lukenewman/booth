/**
 * A track with no release can be managed on its own (migration step 6b).
 * Load-bearing claims:
 *  - the unit `track:<id>` copies that one track to `<artist>/<title>.<ext>`
 *    in Booth's folder, the track points at it, keeps its star, and the
 *    original is untouched;
 *  - a sync keeps the same track on its copy, which now joins a release of
 *    its own named after it (BOO-188: loose tracks are their own releases;
 *    a `track:` unit is what a track had before that);
 *  - its state reads as managed, and going back puts it on the original.
 * Real audio files (ffmpeg tones) in temp dirs; an in-memory database.
 *
 * Run: bun verify scripts/verify-loose-takeover.ts
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { writeTags } from '../src/lib/server/library/tag_writer';
import { readTags } from '../src/lib/server/library/tags';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { listAudioFiles } from '../src/lib/server/sources/local/ingest';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';
import { createTakeoverRun, runTakeover } from '../src/lib/server/takeover/engine';
import { releaseTakeoverState, takeoverStatus } from '../src/lib/server/takeover/status';
import { undoRelease } from '../src/lib/server/takeover/undo';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const tmp = mkdtempSync(join(tmpdir(), 'booth-loose-'));
const booth = join(tmp, 'Booth');
mkdirSync(booth, { recursive: true });
const original = join(tmp, 'Music/loose/Lonely.mp3');
mkdirSync(dirname(original), { recursive: true });
{
  const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=1', '-c:a', 'libmp3lame', '-metadata', 'title=Lonely', '-metadata', 'artist=Solo', original], { stderr: 'pipe' });
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
}
const sha = async (path: string) => { const h = new Bun.CryptoHasher('sha256'); h.update(await Bun.file(path).arrayBuffer()); return h.digest('hex'); };

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

async function sync() {
  const built = await buildLocalResult(db, {
    catalogs: [{ id: 'music', releases: [], tracks: [{ catalogId: 'P1', path: original, track: { title: 'Lonely', artist: 'Solo', facets: {} } }] }],
    boothFiles: listAudioFiles(booth),
    boothRoot: booth,
    groupIdFor: releaseIdForTags,
  }, { fingerprint: audioFingerprint, readTags });
  return collate(db, 'local', { tracks: built.tracks, releases: built.releases });
}
const trackRow = () => db.prepare(`SELECT t.id, t.release_id, t.starred_at, f.path, f.ownership FROM track t
  JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
  JOIN audio_file f ON f.id = sl.external_id WHERE t.title = 'Lonely'`).get() as { id: string; release_id: string | null; starred_at: string | null; path: string; ownership: string };

await sync();
const id = trackRow().id;
assert(trackRow().release_id === null, 'scenario: a track with no release');
db.prepare(`UPDATE track SET starred_at = '2026-03-03' WHERE id = ?`).run(id);
const before = await sha(original);
const unit = `track:${id}`;

// --- 1. managed on its own ---------------------------------------------------------------
{
  const deps = { writeTags, readTags, fingerprint: audioFingerprint, freeBytes: (d: string) => { const s = statfsSync(d); return Number(s.bavail) * Number(s.bsize); } };
  const r = await runTakeover(db, deps, createTakeoverRun(db, [unit]), { root: booth });
  assert(r.done === 1 && r.failed === 0, `done, got ${JSON.stringify(r)}`);
  const t = trackRow();
  assert(t.ownership === 'booth' && t.path === join(booth, 'Solo', 'Lonely.mp3'), `copied to <artist>/<title>, got ${t.path}`);
  assert(t.starred_at === '2026-03-03', 'its star is kept');
  assert((await sha(original)) === before, 'the original is untouched');
  const st = releaseTakeoverState(db, unit);
  assert(st.owned === 1 && st.inPlace === 0, `it reads as managed, got ${JSON.stringify(st)}`);
  const listed = takeoverStatus(db).owned;
  assert(listed.length === 1 && listed[0].releaseId === unit && listed[0].title === 'Lonely' && listed[0].artist === 'Solo' && listed[0].loose === true, `Sources lists it as a managed track, got ${JSON.stringify(listed)}`);
  console.log('ok loose track managed');
}

// --- 2. a sync keeps it ---------------------------------------------------------------------
{
  const c = await sync();
  const t = trackRow();
  assert(c.tracksDeleted === 0 && t.id === id && t.ownership === 'booth' && t.starred_at === '2026-03-03', `same track, star and all, on its copy; got ${JSON.stringify(t)}`);
  const rel = t.release_id ? (db.prepare(`SELECT title FROM release WHERE id = ?`).get(t.release_id) as { title: string } | null) : null;
  assert(rel?.title === 'Lonely', `the copy joins a release of its own, got ${JSON.stringify(rel)}`);
  console.log('ok survives a sync');
}

// --- 3. going back --------------------------------------------------------------------------
{
  const copy = trackRow().path;
  await undoRelease(db, { fingerprint: audioFingerprint }, trackRow().release_id!, { root: booth });
  const t = trackRow();
  assert(t.path === original && t.ownership === 'in_place' && !existsSync(copy), `back on the original, copy gone; got ${JSON.stringify(t)}`);
  const c = await sync();
  assert(c.tracksDeleted === 0 && trackRow().id === id && trackRow().starred_at === '2026-03-03', 'a sync keeps it, star and all');
  console.log('ok going back');
}

console.log('PASS verify-loose-takeover');
process.exit(0);
