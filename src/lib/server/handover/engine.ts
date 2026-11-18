import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { withLibraryLock } from '../library/lock';
import { copiesOf } from '../takeover/undo';
import { MusicError, type MusicApp } from './music';
import { keptPathFor, sameDisk } from './paths';

/**
 * Hand-over (migration step 7): the apps stop using the originals.
 *
 * In order: Music.app is pointed at each copy by script and read back; then
 * each original is renamed into the kept-originals folder, recorded first as
 * 'moving' so a crash can be resolved. Anything failing undoes what was done:
 * originals moved back, Music.app pointed back, rows gone. rekordbox is
 * relocated by the user afterwards (see status.ts).
 *
 * Hand-back reverses it: originals renamed back first (Music.app needs the
 * file there), then Music.app pointed at them. A Music.app failure there is
 * reported, not undone: the originals are back and Music.app plays Booth's
 * copy, which is harmless.
 */
export class HandoverError extends Error {}

const nfc = (p: string | null) => p?.normalize('NFC') ?? null;

export async function handOver(db: Database, deps: { music: MusicApp }, unit: string, opts: { root: string; keptRoot: string }): Promise<{ files: number; musicRepointed: number }> {
  return withLibraryLock(async () => {
    const rows = copiesOf(db, unit);
    if (!rows.length) throw new HandoverError('Booth doesn’t manage this release yet. Let Booth manage it first.');
    if (db.prepare(`SELECT 1 FROM handover_file WHERE unit = ?`).get(unit)) throw new HandoverError('This release is already handed over.');
    for (const r of rows) {
      if (!existsSync(r.copyPath)) throw new HandoverError(`Booth’s copy isn’t there: ${r.copyPath}`);
      if (!existsSync(r.originalPath)) throw new HandoverError(`The original isn’t where Booth expects it: ${r.originalPath}`);
    }
    mkdirSync(opts.keptRoot, { recursive: true });
    for (const r of rows) {
      if (!sameDisk(dirname(r.originalPath), opts.keptRoot)) throw new HandoverError(`This original is on a different disk from the kept-originals folder, so Booth can’t move it there: ${r.originalPath}`);
    }
    const musicIdOf = db.prepare(`SELECT catalog_id FROM catalog_entry WHERE catalog = 'music' AND file_id IN (?, ?) LIMIT 1`);
    const planned = new Set<string>();
    const jobs = rows.map((r) => {
      const kept = keptPathFor(r.originalPath, r.copyPath, opts.root, opts.keptRoot, (p) => planned.has(p) || existsSync(p));
      planned.add(kept);
      return { ...r, kept, musicId: (musicIdOf.get(r.originalId, r.copyId) as { catalog_id: string } | null)?.catalog_id ?? null };
    });

    // 1. Music.app, read back. Any refusal points the done ones back.
    const repointed: typeof jobs = [];
    try {
      for (const j of jobs) {
        if (!j.musicId) continue;
        await deps.music.setLocation(j.musicId, j.copyPath);
        repointed.push(j);
        if (nfc(await deps.music.location(j.musicId)) !== nfc(j.copyPath)) throw new HandoverError(`The Music app didn’t take the new location for ${j.copyPath}.`);
      }
    } catch (e) {
      for (const j of repointed) await deps.music.setLocation(j.musicId!, j.originalPath).catch(() => {});
      throw e instanceof MusicError || e instanceof HandoverError ? new HandoverError(e.message) : e;
    }

    // 2. The originals, recorded before each rename.
    const record = db.prepare(`INSERT INTO handover_file (original_id, unit, from_path, kept_path, music_id, state) VALUES (?, ?, ?, ?, ?, 'moving')`);
    const kept = db.prepare(`UPDATE handover_file SET state = 'kept' WHERE original_id = ?`);
    const follow = db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`);
    const moved: typeof jobs = [];
    try {
      for (const j of jobs) {
        record.run(j.originalId, unit, j.originalPath, j.kept, j.musicId);
        mkdirSync(dirname(j.kept), { recursive: true });
        renameSync(j.originalPath, j.kept);
        moved.push(j);
        db.transaction(() => { kept.run(j.originalId); follow.run(j.kept, j.originalId); })();
      }
    } catch (e) {
      for (const j of moved.reverse()) {
        try { renameSync(j.kept, j.originalPath); follow.run(j.originalPath, j.originalId); } catch { /* left for recovery: its row stays */ continue; }
        db.prepare(`DELETE FROM handover_file WHERE original_id = ?`).run(j.originalId);
      }
      db.prepare(`DELETE FROM handover_file WHERE unit = ? AND state = 'moving'`).run(unit);
      for (const j of repointed) await deps.music.setLocation(j.musicId!, j.originalPath).catch(() => {});
      throw new HandoverError(`Booth couldn’t move an original into the kept-originals folder, so nothing was changed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { files: jobs.length, musicRepointed: repointed.length };
  });
}

export async function handBack(db: Database, deps: { music: MusicApp }, unit: string): Promise<{ files: number; musicNotRepointed: number }> {
  return withLibraryLock(async () => {
    const rows = db.prepare(`SELECT original_id, from_path, kept_path, music_id, state FROM handover_file WHERE unit = ?`).all(unit) as { original_id: string; from_path: string; kept_path: string; music_id: string | null; state: string }[];
    if (!rows.length) throw new HandoverError('This release isn’t handed over.');
    for (const r of rows) {
      if (existsSync(r.from_path)) throw new HandoverError(`Something is already where the original goes back to: ${r.from_path}`);
      if (!existsSync(r.kept_path)) throw new HandoverError(`The original isn’t in the kept-originals folder any more: ${r.kept_path}`);
    }
    const follow = db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`);
    const forget = db.prepare(`DELETE FROM handover_file WHERE original_id = ?`);
    for (const r of rows) {
      mkdirSync(dirname(r.from_path), { recursive: true });
      renameSync(r.kept_path, r.from_path);
      db.transaction(() => { follow.run(r.from_path, r.original_id); forget.run(r.original_id); })();
    }
    let musicNotRepointed = 0;
    for (const r of rows) {
      if (!r.music_id) continue;
      try { await deps.music.setLocation(r.music_id, r.from_path); } catch { musicNotRepointed++; }
    }
    return { files: rows.length, musicNotRepointed };
  });
}

/** At start: a row left 'moving' by a crash becomes 'kept' if the rename happened, else is forgotten. Returns how many were resolved. */
export function recoverHandover(db: Database): number {
  const rows = db.prepare(`SELECT original_id, from_path, kept_path FROM handover_file WHERE state = 'moving'`).all() as { original_id: string; from_path: string; kept_path: string }[];
  for (const r of rows) {
    if (existsSync(r.kept_path) && !existsSync(r.from_path)) {
      db.transaction(() => {
        db.prepare(`UPDATE handover_file SET state = 'kept' WHERE original_id = ?`).run(r.original_id);
        db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`).run(r.kept_path, r.original_id);
      })();
    } else {
      db.prepare(`DELETE FROM handover_file WHERE original_id = ?`).run(r.original_id);
    }
  }
  return rows.length;
}

/** Old path → kept path for every original handed over, keyed NFC: exports made before hand-over still list the old paths. */
export function handedOverPaths(db: Database): Map<string, string> {
  const rows = db.prepare(`SELECT from_path, kept_path FROM handover_file WHERE state = 'kept'`).all() as { from_path: string; kept_path: string }[];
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
