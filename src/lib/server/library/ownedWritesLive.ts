import type { Database } from 'bun:sqlite';
import { resolvedLibraryRoot } from '../sources/local/ingest_env';
import { folderIsReadable } from './folders';
import { fileWriteStatus, flushOwnedWrites, queueOwnedWrite, queueReleaseOwnedWrite, queueStaleCopies, whenFolderReturns } from './ownedWrites';
import { writeTags } from './tag_writer';
import { readTags } from './tags';

const g = globalThis as typeof globalThis & { __boothOwnedWritesResumed?: boolean; __boothGaveUp?: { trackId: string; error: string }[] };
const gaveUp = () => (g.__boothGaveUp ??= []);
/** A track queued again gets another try: it's no longer given up on. */
const retrying = (trackIds: string[]) => { g.__boothGaveUp = gaveUp().filter((f) => !trackIds.includes(f.trackId)); };

/** The app's wiring for owned writes: the real writer, reader and Booth's folder. */
export async function flushOwnedWritesLive(db: Database): Promise<void> {
  try {
    const root = resolvedLibraryRoot();
    const r = await flushOwnedWrites(db, { writeTags, readTags, root });
    // Its drive unplugged: save everything waiting, and anything that fell behind, once it's back.
    if (r.offline) whenFolderReturns(root, () => { queueStaleCopies(db); void flushOwnedWritesLive(db); });
    if (r.written || r.failed.length) console.log(`[owned-writes] wrote ${r.written}, couldn’t write ${r.failed.length}`);
    for (const f of r.failed) console.warn(`[owned-writes] gave up on track ${f.trackId}: ${f.error}`);
    if (r.failed.length) { retrying(r.failed.map((f) => f.trackId)); gaveUp().push(...r.failed); }
  } catch (e) {
    console.error('[owned-writes] flush failed:', e);
  }
}

/** After an edit to these tracks: their managed copies get rewritten once the edits settle. */
export function writeTracksSoon(db: Database, trackIds: string[]): void {
  retrying(trackIds);
  queueOwnedWrite(db, trackIds, () => void flushOwnedWritesLive(db));
}

/** After an edit to a release (vetted): every one of its managed copies. */
export function writeReleaseSoon(db: Database, releaseId: string): void {
  retrying((db.prepare(`SELECT id FROM track WHERE release_id = ?`).all(releaseId) as { id: string }[]).map((r) => r.id));
  queueReleaseOwnedWrite(db, releaseId, () => void flushOwnedWritesLive(db));
}

/** Are your changes saved in your files? For Sources: how many are waiting, and which couldn't be saved. */
export function fileWritesLive(db: Database): ReturnType<typeof fileWriteStatus> & { offline: boolean } {
  const status = fileWriteStatus(db, gaveUp());
  return { ...status, offline: status.pending > 0 && !folderIsReadable(resolvedLibraryRoot()) };
}

/**
 * At server start, once: files that fell behind (Booth quit before an edit
 * was saved, a write failed, a rekordbox import, a newer Booth writing more)
 * are saved like any edit, along with anything left queued.
 */
export function resumeOwnedWritesOnce(db: Database): void {
  if (g.__boothOwnedWritesResumed) return;
  g.__boothOwnedWritesResumed = true;
  const n = queueStaleCopies(db);
  if (n) console.log(`[owned-writes] ${n} managed cop${n === 1 ? 'y is' : 'ies are'} out of date`);
  void flushOwnedWritesLive(db);
}
