import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { withLibraryLock } from '../library/lock';
import { copiesOf } from '../takeover/undo';
import { MusicError, type MusicApp } from './music';
import { keptPathFor, moveNoClobber, sameDisk, sameNameKey } from './paths';

/**
 * Hand-over (migration step 7): the apps stop using the originals.
 *
 * Every track of the release is recorded before anything changes, and its
 * row stays until everything about it is back to how it was: where the
 * original is (`place`) and whether Music.app may be playing Booth's copy
 * (`music_on_copy`, set just before Music.app is told). So nothing done to
 * Music.app or the files is ever unrecorded, whatever fails or crashes.
 *
 * Hand-over, in order: Music.app is pointed at each copy and read back; then
 * each original is moved into the kept-originals folder. A failure undoes what
 * it can; what it can't stays recorded (the release then reads as needing a
 * hand-back). Once every original has moved the rows are marked complete, so
 * a crash before that is rolled back as a whole at start.
 *
 * Hand-back moves the originals home, then points Music.app at them. A track
 * Music.app won't take keeps its row: "go back" stays refused, and handing back
 * again finishes it.
 */
export class HandoverError extends Error {}

interface Row { original_id: string; unit: string; from_path: string; kept_path: string; music_id: string | null; place: 'home' | 'moving' | 'kept'; music_on_copy: number; complete: number }

const nfc = (p: string | null) => p?.normalize('NFC') ?? null;
const rowsOf = (db: Database, unit: string) => db.prepare(`SELECT * FROM handover_file WHERE unit = ?`).all(unit) as Row[];
const follow = (db: Database, id: string, path: string) => db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`).run(path, id);
const setPlace = (db: Database, id: string, place: Row['place'], path: string) =>
  db.transaction(() => { db.prepare(`UPDATE handover_file SET place = ? WHERE original_id = ?`).run(place, id); follow(db, id, path); })();
const setMusic = (db: Database, id: string, onCopy: boolean) => db.prepare(`UPDATE handover_file SET music_on_copy = ? WHERE original_id = ?`).run(onCopy ? 1 : 0, id);
/** Forget tracks that are back to how they were before hand-over. */
const settle = (db: Database, unit: string) => db.prepare(`DELETE FROM handover_file WHERE unit = ? AND place = 'home' AND music_on_copy = 0`).run(unit);

/** Point Music.app back at the originals of these rows; returns how many it wouldn't take. */
async function musicHome(db: Database, music: MusicApp, rows: Row[]): Promise<number> {
  let refused = 0;
  for (const r of rows) {
    if (!r.music_on_copy || !r.music_id) continue;
    try { await music.setLocation(r.music_id, r.from_path); setMusic(db, r.original_id, false); } catch { refused++; }
  }
  return refused;
}

export async function handOver(db: Database, deps: { music: MusicApp }, unit: string, opts: { root: string; keptRoot: string }): Promise<{ files: number; musicRepointed: number }> {
  return withLibraryLock(async () => {
    const copies = copiesOf(db, unit);
    if (!copies.length) throw new HandoverError('Booth doesn’t manage this release yet. Let Booth manage it first.');
    const existing = rowsOf(db, unit);
    if (existing.some((r) => r.place !== 'home')) throw new HandoverError('This release is already handed over.');
    if (existing.length) throw new HandoverError('The Music app still plays Booth’s copies of some of these tracks from before. Hand back first to finish that.');
    for (const r of copies) {
      if (!existsSync(r.copyPath)) throw new HandoverError(`Booth’s copy isn’t there: ${r.copyPath}`);
      if (!existsSync(r.originalPath)) throw new HandoverError(`The original isn’t where Booth expects it: ${r.originalPath}`);
    }
    mkdirSync(opts.keptRoot, { recursive: true });
    for (const r of copies) {
      if (!sameDisk(dirname(r.originalPath), opts.keptRoot)) throw new HandoverError(`This original is on a different disk from the kept-originals folder, so Booth can’t move it there: ${r.originalPath}`);
    }
    const musicIdOf = db.prepare(`SELECT catalog_id FROM catalog_entry WHERE catalog = 'music' AND file_id IN (?, ?) LIMIT 1`);
    const planned = new Set<string>();
    const jobs = copies.map((r) => {
      const kept = keptPathFor(r.originalPath, r.copyPath, opts.root, opts.keptRoot, (p) => planned.has(sameNameKey(p)) || existsSync(p));
      planned.add(sameNameKey(kept));
      return { ...r, kept, musicId: (musicIdOf.get(r.originalId, r.copyId) as { catalog_id: string } | null)?.catalog_id ?? null };
    });

    // 0. Every track recorded before anything changes.
    const record = db.prepare(`INSERT INTO handover_file (original_id, unit, from_path, kept_path, music_id, place) VALUES (?, ?, ?, ?, ?, 'home')`);
    db.transaction(() => { for (const j of jobs) record.run(j.originalId, unit, j.originalPath, j.kept, j.musicId); })();

    const undo = async (reason: string): Promise<never> => {
      // Originals home (newest first), then Music.app; whatever can't be undone stays recorded.
      for (const r of rowsOf(db, unit).reverse()) {
        if (r.place === 'home') continue;
        if (existsSync(r.kept_path) && !existsSync(r.from_path)) {
          try { moveNoClobber(r.kept_path, r.from_path); } catch { continue; }
        }
        if (existsSync(r.from_path)) setPlace(db, r.original_id, 'home', r.from_path);
      }
      const refused = await musicHome(db, deps.music, rowsOf(db, unit));
      settle(db, unit);
      const left = rowsOf(db, unit).length;
      throw new HandoverError(left
        ? `${reason} Booth undid what it could; ${refused ? 'the Music app still plays some of Booth’s copies' : 'some originals couldn’t be put back'}. Hand back to finish putting things back.`
        : `${reason} Nothing was changed.`);
    };

    // 1. Music.app, read back.
    let repointed = 0;
    for (const j of jobs) {
      if (!j.musicId) continue;
      setMusic(db, j.originalId, true);
      try {
        await deps.music.setLocation(j.musicId, j.copyPath);
        if (nfc(await deps.music.location(j.musicId)) !== nfc(j.copyPath)) throw new HandoverError(`The Music app didn’t take the new location for ${j.copyPath}.`);
      } catch (e) {
        // Refused outright: if Music.app still has the original, nothing about this track changed.
        try { if (nfc(await deps.music.location(j.musicId)) === nfc(j.originalPath)) setMusic(db, j.originalId, false); } catch { /* unknown: stays recorded */ }
        await undo(e instanceof MusicError || e instanceof HandoverError ? e.message : String(e));
      }
      repointed++;
    }

    // 2. The originals.
    for (const j of jobs) {
      db.prepare(`UPDATE handover_file SET place = 'moving' WHERE original_id = ?`).run(j.originalId);
      try {
        mkdirSync(dirname(j.kept), { recursive: true });
        moveNoClobber(j.originalPath, j.kept);
      } catch (e) {
        await undo(`Booth couldn’t move an original into the kept-originals folder (${e instanceof Error ? e.message : String(e)}).`);
      }
      setPlace(db, j.originalId, 'kept', j.kept);
    }
    db.prepare(`UPDATE handover_file SET complete = 1 WHERE unit = ?`).run(unit);
    return { files: jobs.length, musicRepointed: repointed };
  });
}

export async function handBack(db: Database, deps: { music: MusicApp }, unit: string): Promise<{ files: number; musicNotRepointed: number }> {
  return withLibraryLock(async () => {
    resolveAgainstDisk(db, rowsOf(db, unit));
    const rows = rowsOf(db, unit);
    if (!rows.length) throw new HandoverError('This release isn’t handed over.');
    const away = rows.filter((r) => r.place === 'kept');
    for (const r of away) {
      if (existsSync(r.from_path)) throw new HandoverError(`Something is already where the original goes back to: ${r.from_path}`);
      if (!existsSync(r.kept_path)) throw new HandoverError(`The original isn’t in the kept-originals folder any more: ${r.kept_path}`);
    }
    for (const r of away) {
      mkdirSync(dirname(r.from_path), { recursive: true });
      moveNoClobber(r.kept_path, r.from_path);
      setPlace(db, r.original_id, 'home', r.from_path);
    }
    const musicNotRepointed = await musicHome(db, deps.music, rowsOf(db, unit));
    settle(db, unit);
    return { files: away.length, musicNotRepointed };
  });
}

/** Trust the disk over a row a crash left behind: the original is wherever it actually is. */
function resolveAgainstDisk(db: Database, rows: Row[]): void {
  for (const r of rows) {
    if (r.place === 'home') continue;
    const atKept = existsSync(r.kept_path), atHome = existsSync(r.from_path);
    if (atKept && !atHome) { if (r.place !== 'kept') setPlace(db, r.original_id, 'kept', r.kept_path); }
    else if (atHome && !atKept) setPlace(db, r.original_id, 'home', r.from_path);
  }
}

/**
 * At start: rows are checked against the disk, and a hand-over a crash
 * interrupted (not complete) is rolled back as a whole: its moved originals go
 * home. Music.app can't be driven at start, so tracks it may still play from
 * the copies stay recorded until a hand-back. Returns how many rows it looked at.
 */
export function recoverHandover(db: Database): number {
  const all = db.prepare(`SELECT * FROM handover_file`).all() as Row[];
  resolveAgainstDisk(db, all);
  for (const unit of new Set(all.filter((r) => !r.complete).map((r) => r.unit))) {
    for (const r of rowsOf(db, unit)) {
      if (r.place !== 'kept' || existsSync(r.from_path)) continue;
      try { moveNoClobber(r.kept_path, r.from_path); setPlace(db, r.original_id, 'home', r.from_path); } catch { /* stays recorded; hand-back retries */ }
    }
  }
  for (const unit of new Set(all.map((r) => r.unit))) settle(db, unit);
  return all.length;
}

/** Old path → kept path for every original handed over, keyed NFC: exports made before hand-over still list the old paths. */
export function handedOverPaths(db: Database): Map<string, string> {
  const rows = db.prepare(`SELECT from_path, kept_path FROM handover_file WHERE place = 'kept'`).all() as { from_path: string; kept_path: string }[];
  return new Map(rows.map((r) => [r.from_path.normalize('NFC'), r.kept_path]));
}

const once = globalThis as typeof globalThis & { __boothHandoverRecovered?: boolean };

/** Once per server (the start-up hook runs on every request). */
export function recoverHandoverOnce(db: Database): void {
  if (once.__boothHandoverRecovered) return;
  once.__boothHandoverRecovered = true;
  const n = recoverHandover(db);
  if (n) console.log(`[handover] resolved ${n} original${n === 1 ? '' : 's'} left mid-move`);
}

/**
 * Booth's copy path → where its original lived before hand-over (or lives
 * now, if not handed over). Once Music.app plays the copies its export lists
 * their paths, and anything keyed by the original's place in Music's media
 * folder (the recovered date-added history) must still find it.
 */
export function originalLocations(db: Database): (path: string) => string {
  const rows = db
    .prepare(
      `SELECT c.path AS copy, COALESCE(h.from_path, o.path) AS original FROM audio_file c
         JOIN audio_file o ON o.id = c.copy_of
         LEFT JOIN handover_file h ON h.original_id = o.id
        WHERE c.ownership = 'booth'`,
    )
    .all() as { copy: string; original: string }[];
  const byCopy = new Map(rows.map((r) => [r.copy.normalize('NFC'), r.original]));
  return (path) => byCopy.get(path.normalize('NFC')) ?? path;
}
