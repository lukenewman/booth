import type { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { factsForTrack } from '../takeover/engine';
import { tagDifferences } from '../takeover/rebuild';
import { withLibraryLock } from './lock';
import { WRITABLE } from './migration';
import type { writeTags as WriteTags } from './tag_writer';
import type { FileTags, readTags as ReadTags } from './tags';

/**
 * Edits to a managed release (star, note, vetted, tempo) written into its
 * copies. Queued per track in the database, so a burst of edits is one
 * rewrite holding the latest state, and nothing is lost across a restart.
 * Writes take turns with sync through the library lock: a sync scanning a
 * file mid-rewrite would read half a file. Only Booth's own copies inside
 * its folder, in a format it can tag, are ever written; anything else is
 * skipped and its row cleared.
 */
export const OWNED_WRITE_DELAY_MS = 1500;
const MAX_ATTEMPTS = 5;

export interface OwnedWriteDeps { writeTags: typeof WriteTags; readTags: typeof ReadTags; root: string }

const g = globalThis as typeof globalThis & { __boothOwnedWriteTimer?: ReturnType<typeof setTimeout> | null };

/** Record that these tracks' files need rewriting; with `flush`, run it once the edits settle. */
export function queueOwnedWrite(db: Database, trackIds: string[], flush?: () => void): void {
  const ins = db.prepare(`INSERT INTO owned_write (track_id) VALUES (?) ON CONFLICT(track_id) DO UPDATE SET queued_at = excluded.queued_at`);
  db.transaction(() => { for (const id of trackIds) ins.run(id); })();
  if (!flush) return;
  if (g.__boothOwnedWriteTimer) clearTimeout(g.__boothOwnedWriteTimer);
  g.__boothOwnedWriteTimer = setTimeout(() => { g.__boothOwnedWriteTimer = null; flush(); }, OWNED_WRITE_DELAY_MS);
}

/** Every track of a release: vetted is written onto each of its files. */
export function queueReleaseOwnedWrite(db: Database, releaseId: string, flush?: () => void): void {
  const ids = (db.prepare(`SELECT id FROM track WHERE release_id = ?`).all(releaseId) as { id: string }[]).map((r) => r.id);
  queueOwnedWrite(db, ids, flush);
}

const isUnder = (p: string, root: string) => p.startsWith(root.endsWith('/') ? root : root + '/');

/** Is this a file Booth may write: its own copy, inside its folder, in a format it can tag? */
export function isWritableManagedFile(f: { path: string; ownership: string }, root: string): boolean {
  return f.ownership === 'booth' && isUnder(f.path, root) && WRITABLE.has(extname(f.path).toLowerCase());
}

/** After a write: the file-list row says what's on disk now, so the next sync sees nothing changed. */
export async function refreshFileRow(db: Database, fileId: string, path: string, readTags: typeof ReadTags): Promise<void> {
  const st = statSync(path);
  const tags = await readTags(path);
  db.prepare(`UPDATE audio_file SET size = ?, mtime_ms = ?, tags = ? WHERE id = ?`).run(st.size, Math.floor(st.mtimeMs), JSON.stringify(tags), fileId);
}

export async function flushOwnedWrites(db: Database, deps: OwnedWriteDeps): Promise<{ written: number; skipped: number; failed: { trackId: string; error: string }[] }> {
  const out = { written: 0, skipped: 0, failed: [] as { trackId: string; error: string }[] };
  await withLibraryLock(async () => {
    const rows = db.prepare(`SELECT track_id, attempts FROM owned_write ORDER BY queued_at`).all() as { track_id: string; attempts: number }[];
    const fileOf = db.prepare(
      `SELECT f.id, f.path, f.ownership FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
        WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = ?`,
    );
    const done = db.prepare(`DELETE FROM owned_write WHERE track_id = ?`);
    for (const r of rows) {
      const file = fileOf.get(r.track_id) as { id: string; path: string; ownership: string } | null;
      if (!file || !isWritableManagedFile(file, deps.root)) {
        out.skipped++;
        done.run(r.track_id);
        continue;
      }
      try {
        await deps.writeTags(file.path, factsForTrack(db, r.track_id));
        await refreshFileRow(db, file.id, file.path, deps.readTags);
        out.written++;
        done.run(r.track_id);
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        if (r.attempts + 1 >= MAX_ATTEMPTS) {
          out.failed.push({ trackId: r.track_id, error });
          done.run(r.track_id);
        } else {
          db.prepare(`UPDATE owned_write SET attempts = attempts + 1, last_error = ? WHERE track_id = ?`).run(error, r.track_id);
        }
      }
    }
  });
  return out;
}

/**
 * Managed copies whose tags no longer say what Booth knows (made before the
 * release key existed, a tempo written cut off, a rekordbox import since)
 * get rewritten. Compared against each copy's cached tags, so nothing is read
 * from disk. Returns how many were queued.
 */
export function queueStaleCopies(db: Database): number {
  const rows = db
    .prepare(
      `SELECT sl.entity_id AS id, c.tags FROM audio_file c
         JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = c.id
        WHERE c.copy_of IS NOT NULL AND c.ownership = 'booth'`,
    )
    .all() as { id: string; tags: string | null }[];
  const stale: string[] = [];
  for (const r of rows) {
    let tags: FileTags | null = null;
    try { tags = r.tags ? (JSON.parse(r.tags) as FileTags) : null; } catch { tags = null; }
    // A copy with no Booth tags at all (a WAV copied as it was) has nothing to bring up to date.
    if (!tags || !Object.keys(tags.booth ?? {}).length) continue;
    if (tagDifferences(factsForTrack(db, r.id), tags).length) stale.push(r.id);
  }
  queueOwnedWrite(db, stale);
  return stale.length;
}
