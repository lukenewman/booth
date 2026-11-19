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

// --- 5. a crash mid hand-over is rolled back as a whole at start; Music.app is left for hand-back (review I2) --
{
  const kept0 = join(keptRoot, 'Artist/Album/01 One.m4a');
  const kept1 = join(keptRoot, 'Artist/Album/02 Two.m4a');
  // The crash: both tracks repointed in Music.app, the first original moved, its row not yet marked; the second untouched.
  const ins = db.prepare(`INSERT INTO handover_file (original_id, unit, from_path, kept_path, music_id, place, music_on_copy, complete) VALUES (?, ?, ?, ?, ?, ?, 1, 0)`);
  ins.run('o0', unit, originals[0], kept0, 'PID0', 'moving');
  ins.run('o1', unit, originals[1], kept1, 'PID1', 'home');
  mkdirSync(dirname(kept0), { recursive: true });
  Bun.spawnSync(['mv', originals[0], kept0]);
  recoverHandover(db);
  assert(originals.every(existsSync) && !existsSync(kept0) && pathOf('o0') === originals[0], 'the moved original is put back, and the file list says so');
  const { handoverState } = await import('../src/lib/server/handover/status');
  let st = handoverState(db, unit);
  assert(!st.handedOver && st.musicPending === 2, `not handed over; both tracks remembered as still on the copies in Music.app; got ${JSON.stringify(st)}`);
  let again: unknown;
  try { await handOver(db, { music }, unit, { root, keptRoot }); } catch (e) { again = e; }
  assert(again instanceof HandoverError && /hand back/i.test(again.message), `hand-over waits for the hand-back to finish, got ${again}`);
  music.at.set('PID0', copies[0]); music.at.set('PID1', copies[1]);
  await handBack(db, { music }, unit);
  assert(music.at.get('PID0') === originals[0] && music.at.get('PID1') === originals[1] && rows() === 0, 'hand-back points Music.app home and clears the record');
  // A crash during a rollback: the file went back but its row still says kept. Recovery trusts the disk.
  ins.run('o0', unit, originals[0], kept0, null, 'kept');
  db.prepare(`UPDATE handover_file SET music_on_copy = 0, complete = 1`).run();
  recoverHandover(db);
  assert(rows() === 0 && pathOf('o0') === originals[0], 'a row the disk contradicts is resolved, not left blocking hand-back');
  st = handoverState(db, unit);
  assert(!st.handedOver && st.musicPending === 0, `clean, got ${JSON.stringify(st)}`);
  console.log('ok recovery');
}

// --- 5b. hand-back with Music.app refusing: remembered, and "go back" is refused until it's done (review I1) --
{
  await handOver(db, { music }, unit, { root, keptRoot });
  const refusing: MusicApp = { async setLocation() { throw new MusicError('Booth isn’t allowed to control the Music app.'); }, async location() { return null; } };
  const r = await handBack(db, { music: refusing }, unit);
  assert(r.files === 2 && r.musicNotRepointed === 2 && originals.every(existsSync), `originals back, Music.app not; got ${JSON.stringify(r)}`);
  assert(rows() === 2, 'the tracks Music.app still plays from the copies are remembered');
  const { undoRelease } = await import('../src/lib/server/takeover/undo');
  const { TakeoverError } = await import('../src/lib/server/takeover/engine');
  let err: unknown;
  try { await undoRelease(db, { fingerprint: async () => 'fp' }, unit, { root }); } catch (e) { err = e; }
  assert(err instanceof TakeoverError && /Music app/.test(err.message), `go back refused while Music.app plays the copies, got ${err}`);
  assert(copies.every(existsSync), 'the copies are still there');
  await handBack(db, { music }, unit);
  assert(rows() === 0 && music.at.get('PID0') === originals[0], 'a second hand-back finishes it');
  console.log('ok music pending');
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

// --- 7. names differing only in case can't overwrite each other in the kept folder (review I3) -----------
{
  const o = [put(join(media, 'Case/A/track.m4a'), 'first'), put(join(media, 'Case/B/TRACK.m4a'), 'second')];
  const c = [put(join(root, 'Case/Album/01 Track.m4a')), put(join(root, 'Case/Album/02 Track.m4a'))];
  o.forEach((p, i) => db.prepare(`INSERT INTO audio_file (id, path, ownership, present) VALUES (?, ?, 'in_place', 1)`).run(`co${i}`, p));
  c.forEach((p, i) => db.prepare(`INSERT INTO audio_file (id, path, ownership, copy_of, present) VALUES (?, ?, 'booth', ?, 1)`).run(`cc${i}`, p, `co${i}`));
  collate(db, 'local', {
    releases: [{ externalId: 'itunes-album:case', title: 'Album', artist: 'Case', year: 2020 }],
    tracks: c.map((p, i) => ({ externalId: `cc${i}`, durableId: true, title: `Track ${i}`, artist: 'Case', album: 'Album', position: String(i + 1), filePath: p, releaseExternalId: 'itunes-album:case' })),
  });
  const caseUnit = (db.prepare(`SELECT id FROM release WHERE artist_id = (SELECT id FROM artist WHERE name = 'Case')`).get() as { id: string }).id;
  await handOver(db, { music }, caseUnit, { root, keptRoot });
  const kept = (db.prepare(`SELECT kept_path FROM handover_file WHERE unit = ?`).all(caseUnit) as { kept_path: string }[]).map((r) => r.kept_path);
  const bodies = kept.map((p) => (existsSync(p) ? require('node:fs').readFileSync(p, 'utf8') : null)).sort();
  assert(JSON.stringify(bodies) === JSON.stringify(['first', 'second']), `both originals survive, got ${JSON.stringify(kept)} → ${JSON.stringify(bodies)}`);
  await handBack(db, { music }, caseUnit);
  console.log('ok no overwrite');
}

console.log('PASS verify-handover');
