import type { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { factsForTrack } from '../takeover/engine';
import { tagDifferences } from '../takeover/rebuild';
import { folderIsReadable } from './folders';
import { withLibraryLock } from './lock';
import { WRITABLE } from './migration';
import type { BoothTrackFacts } from './tag_schema';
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

/**
 * What an edit writes: everything Booth knows except names. A managed copy's
 * names are its own (Booth reads them from it) and change only by a rename;
 * the library's release artist and year can carry another source's values
 * (a Discogs sync sets a paired release's pressing year), which must never
 * reach the file.
 */
export function editFacts(db: Database, trackId: string): BoothTrackFacts {
  const { names: _names, ...facts } = factsForTrack(db, trackId);
  return facts;
}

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

export async function flushOwnedWrites(db: Database, deps: OwnedWriteDeps): Promise<{ written: number; skipped: number; failed: { trackId: string; error: string }[]; offline?: true }> {
  const out: { written: number; skipped: number; failed: { trackId: string; error: string }[]; offline?: true } = { written: 0, skipped: 0, failed: [] };
  // Booth's folder unplugged (an external drive): everything waits, untouched,
  // for it to come back. Writing now would fail every file and use up its tries,
  // and its copies would read as "not Booth's to write" and be dropped.
  const waitingOnCopies = db
    .prepare(
      `SELECT 1 FROM owned_write w JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = w.track_id
         JOIN audio_file f ON f.id = sl.external_id WHERE f.ownership = 'booth' LIMIT 1`,
    )
    .get();
  if (waitingOnCopies && !folderIsReadable(deps.root)) {
    out.offline = true;
    return out;
  }
  await withLibraryLock(async () => {
    const rows = db.prepare(`SELECT track_id, attempts, queued_at FROM owned_write ORDER BY queued_at`).all() as { track_id: string; attempts: number; queued_at: string }[];
    const fileOf = db.prepare(
      `SELECT f.id, f.path, f.ownership FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
        WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = ?`,
    );
    // Cleared only if nothing was queued for the track since it was read: an
    // edit landing mid-write stays queued, and the next flush writes it.
    const finished = db.prepare(`DELETE FROM owned_write WHERE track_id = ? AND queued_at = ?`);
    for (const r of rows) {
      const file = fileOf.get(r.track_id) as { id: string; path: string; ownership: string } | null;
      if (!file || !isWritableManagedFile(file, deps.root)) {
        out.skipped++;
        finished.run(r.track_id, r.queued_at);
        continue;
      }
      try {
        await deps.writeTags(file.path, editFacts(db, r.track_id));
        await refreshFileRow(db, file.id, file.path, deps.readTags);
        out.written++;
        finished.run(r.track_id, r.queued_at);
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        if (r.attempts + 1 >= MAX_ATTEMPTS) {
          out.failed.push({ trackId: r.track_id, error });
          finished.run(r.track_id, r.queued_at);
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
    if (tagDifferences(editFacts(db, r.id), tags).length) stale.push(r.id);
  }
  queueOwnedWrite(db, stale);
  return stale.length;
}

/**
 * Are your changes saved in your files? How many tracks are waiting to be
 * written, and which couldn't be: still queued after a failed try, or given
 * up on (`gaveUp`, kept by the caller since their rows are gone).
 */
export function fileWriteStatus(db: Database, gaveUp: { trackId: string; error: string }[]): { pending: number; failed: { trackId: string; title: string; error: string }[] } {
  const pending = (db.prepare(`SELECT COUNT(*) AS n FROM owned_write`).get() as { n: number }).n;
  const waiting = db.prepare(`SELECT track_id AS trackId, last_error AS error FROM owned_write WHERE last_error IS NOT NULL`).all() as { trackId: string; error: string }[];
  const titleOf = db.prepare(`SELECT title FROM track WHERE id = ?`);
  const failed = [...waiting, ...gaveUp].map((f) => ({ ...f, title: (titleOf.get(f.trackId) as { title: string } | null)?.title ?? 'a track no longer in the library' }));
  return { pending, failed };
}

const watch = globalThis as typeof globalThis & { __boothFolderWatch?: ReturnType<typeof setInterval> | null };

/**
 * Call `onBack` once, as soon as Booth's folder can be read again (an external
 * drive plugged back in). One watch at a time; a new call replaces the last.
 */
export function whenFolderReturns(root: string, onBack: () => void, everyMs = 30_000): void {
  if (watch.__boothFolderWatch) clearInterval(watch.__boothFolderWatch);
  watch.__boothFolderWatch = null;
  const check = () => {
    if (!folderIsReadable(root)) return false;
    if (watch.__boothFolderWatch) clearInterval(watch.__boothFolderWatch);
    watch.__boothFolderWatch = null;
    onBack();
    return true;
  };
  if (!check()) watch.__boothFolderWatch = setInterval(check, everyMs);
}
