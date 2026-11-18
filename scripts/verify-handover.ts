/**
 * Hand-over for one release (migration step 7). Load-bearing claims:
 *  - Music.app is pointed at each copy, the originals move into the kept
 *    folder, the file list follows them, and hand-back reverses all of it;
 *  - Music.app refusing, or a move failing, leaves nothing changed;
 *  - a crash between recording and renaming is resolved at start.
 * Real files in temp dirs; Music.app faked; an in-memory database.
 * Run: bun verify scripts/verify-handover.ts
 */
import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { handBack, handOver, HandoverError, recoverHandover } from '../src/lib/server/handover/engine';
import { MusicError, type MusicApp } from '../src/lib/server/handover/music';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const tmp = mkdtempSync(join(tmpdir(), 'booth-handover-'));
const root = join(tmp, 'Booth'), keptRoot = join(tmp, 'Booth Kept Originals'), media = join(tmp, 'Music/Media.localized/Music');
const put = (p: string, body = 'audio') => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, body); return p; };

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const titles = ['One', 'Two'];
// Each original in its own folder, so the second's move can be made to fail after the first's succeeded.
const originals = titles.map((t, i) => put(join(media, `Artist/Album ${i + 1}/0${i + 1} ${t}.m4a`)));
const copies = titles.map((t, i) => put(join(root, `Artist/Album/0${i + 1} ${t}.m4a`)));
originals.forEach((p, i) => db.prepare(`INSERT INTO audio_file (id, path, ownership, present) VALUES (?, ?, 'in_place', 1)`).run(`o${i}`, p));
copies.forEach((p, i) => db.prepare(`INSERT INTO audio_file (id, path, ownership, copy_of, present) VALUES (?, ?, 'booth', ?, 1)`).run(`c${i}`, p, `o${i}`));
collate(db, 'local', {
  releases: [{ externalId: 'itunes-album:rel', title: 'Album', artist: 'Artist', year: 2020 }],
  tracks: titles.map((t, i) => ({ externalId: `c${i}`, durableId: true, title: t, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: copies[i], releaseExternalId: 'itunes-album:rel' })),
});
originals.forEach((p, i) => db.prepare(`INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at) VALUES ('music', ?, ?, ?, 'now')`).run(`PID${i}`, `o${i}`, p));
const unit = (db.prepare(`SELECT id FROM release`).get() as { id: string }).id;

/** A fake Music.app: remembers locations; can be told to refuse. */
function fakeMusic(refuseOn?: string): MusicApp & { at: Map<string, string> } {
  const at = new Map(originals.map((p, i) => [`PID${i}`, p]));
  return {
    at,
    async setLocation(id, path) { if (id === refuseOn) throw new MusicError('Booth isn’t allowed to control the Music app.'); at.set(id, path); },
    async location(id) { return at.get(id) ?? null; },
  };
}
const pathOf = (id: string) => (db.prepare(`SELECT path FROM audio_file WHERE id = ?`).get(id) as { path: string }).path;
const rows = () => (db.prepare(`SELECT COUNT(*) AS n FROM handover_file`).get() as { n: number }).n;

// --- 1. Music.app refuses partway: nothing moves, the first track is pointed back --------------
{
  const music = fakeMusic('PID1');
  let err: unknown;
  try { await handOver(db, { music }, unit, { root, keptRoot }); } catch (e) { err = e; }
  assert(err instanceof HandoverError && /allowed/.test(err.message), `refused with Music.app's reason, got ${err}`);
  assert(music.at.get('PID0') === originals[0], 'the track already repointed is pointed back');
  assert(originals.every(existsSync) && rows() === 0 && pathOf('o0') === originals[0], 'nothing moved, nothing recorded');
  console.log('ok music refusal rolls back');
}

// --- 2. a move fails halfway: the moved original comes back, Music.app is pointed back ----------
{
  const music = fakeMusic();
  // The second original can't leave its folder (no write permission there); the first moves fine.
  chmodSync(dirname(originals[1]), 0o555);
  let err: unknown;
  try { await handOver(db, { music }, unit, { root, keptRoot }); } catch (e) { err = e; }
  chmodSync(dirname(originals[1]), 0o755);
  assert(err instanceof HandoverError, `refused, got ${err}`);
  assert(originals.every(existsSync) && rows() === 0 && pathOf('o0') === originals[0], 'the first original moved back, nothing recorded');
  assert(music.at.get('PID0') === originals[0] && music.at.get('PID1') === originals[1], 'Music.app pointed back at the originals');
  console.log('ok failed move rolls back');
}

// --- 3. hand over: Music.app on the copies, originals kept, file list follows ------------------
const music = fakeMusic();
{
  const r = await handOver(db, { music }, unit, { root, keptRoot });
  assert(r.files === 2 && r.musicRepointed === 2, `two files, two tracks repointed, got ${JSON.stringify(r)}`);
  const kept = titles.map((t, i) => join(keptRoot, `Artist/Album/0${i + 1} ${t}.m4a`));
  assert(kept.every(existsSync) && !originals.some(existsSync), 'originals moved into the kept folder');
  assert(pathOf('o0') === kept[0] && music.at.get('PID0') === copies[0], 'file list and Music.app follow');
  assert(rows() === 2, 'recorded');
  let again: unknown;
  try { await handOver(db, { music }, unit, { root, keptRoot }); } catch (e) { again = e; }
  assert(again instanceof HandoverError && /already/.test(again.message), 'a second hand-over is refused');
  console.log('ok hand over');
}

// --- 4. hand back: everything returns ----------------------------------------------------------
{
  const r = await handBack(db, { music }, unit);
  assert(r.files === 2 && r.musicNotRepointed === 0, `two back, got ${JSON.stringify(r)}`);
  assert(originals.every(existsSync) && pathOf('o0') === originals[0] && music.at.get('PID0') === originals[0] && rows() === 0, 'originals, file list and Music.app back as they were');
  console.log('ok hand back');
}

// --- 5. a crash between recording and renaming is resolved at start ----------------------------
{
  const kept0 = join(keptRoot, 'Artist/Album/01 One.m4a');
  // Recorded, renamed, but the crash came before the row was marked kept.
  db.prepare(`INSERT INTO handover_file (original_id, unit, from_path, kept_path, state) VALUES ('o0', ?, ?, ?, 'moving')`).run(unit, originals[0], kept0);
  mkdirSync(dirname(kept0), { recursive: true });
  Bun.spawnSync(['mv', originals[0], kept0]);
  // Recorded, never renamed.
  db.prepare(`INSERT INTO handover_file (original_id, unit, from_path, kept_path, state) VALUES ('o1', ?, ?, ?, 'moving')`).run(unit, originals[1], join(keptRoot, 'Artist/Album/02 Two.m4a'));
  assert(recoverHandover(db) === 2, 'both resolved');
  const r0 = db.prepare(`SELECT state FROM handover_file WHERE original_id = 'o0'`).get() as { state: string } | null;
  assert(r0?.state === 'kept' && pathOf('o0') === kept0, 'the renamed one is kept, and the file list says where');
  assert(!db.prepare(`SELECT 1 FROM handover_file WHERE original_id = 'o1'`).get() && pathOf('o1') === originals[1], 'the one never renamed is forgotten');
  await handBack(db, { music }, unit);
  assert(originals.every(existsSync) && rows() === 0, 'and a partial hand-over hands back');
  console.log('ok recovery');
}

// --- 6. state: handed over, and whether rekordbox has been relocated --------------------------
{
  const { handoverState } = await import('../src/lib/server/handover/status');
  let s = handoverState(db, unit);
  assert(!s.handedOver && s.files === 0, `not handed over, got ${JSON.stringify(s)}`);
  await handOver(db, { music }, unit, { root, keptRoot });
  const tracks = (db.prepare(`SELECT id FROM track ORDER BY position`).all() as { id: string }[]).map((r) => r.id);
  s = handoverState(db, unit);
  assert(s.handedOver && s.files === 2 && s.at && s.rekordbox === 'none', `handed over, rekordbox not involved; got ${JSON.stringify(s)}`);
  const loc = db.prepare(`INSERT OR REPLACE INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'location', ?)`);
  loc.run(tracks[0], JSON.stringify(copies[0])); loc.run(tracks[1], JSON.stringify(originals[1]));
  s = handoverState(db, unit);
  assert(s.rekordbox === 'waiting' && s.rekordboxWaiting === 1, `one still on its original in rekordbox, got ${JSON.stringify(s)}`);
  loc.run(tracks[1], JSON.stringify(copies[1]));
  assert(handoverState(db, unit).rekordbox === 'done', 'both relocated');
  await handBack(db, { music }, unit);
  console.log('ok state');
}

console.log('PASS verify-handover');
