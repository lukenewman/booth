import type { Database } from 'bun:sqlite';
import { resolvedLibraryRoot } from '../sources/local/ingest_env';
import { checkManagedCopies, flushOwnedWrites, queueOwnedWrite, queueReleaseOwnedWrite, type ManagedCopiesCheck } from './ownedWrites';
import { writeTags } from './tag_writer';
import { readTags } from './tags';

/** The app's wiring for owned writes: the real writer, reader and Booth's folder. */
export async function flushOwnedWritesLive(db: Database): Promise<void> {
  try {
    const r = await flushOwnedWrites(db, { writeTags, readTags, root: resolvedLibraryRoot() });
    if (r.written || r.failed.length) console.log(`[owned-writes] wrote ${r.written}, couldn’t write ${r.failed.length}`);
    for (const f of r.failed) console.warn(`[owned-writes] gave up on track ${f.trackId}: ${f.error}`);
  } catch (e) {
    console.error('[owned-writes] flush failed:', e);
  }
}

/** After an edit to these tracks: their managed copies get rewritten once the edits settle. */
export function writeTracksSoon(db: Database, trackIds: string[]): void {
  queueOwnedWrite(db, trackIds, () => void flushOwnedWritesLive(db));
}

/** After an edit to a release (vetted): every one of its managed copies. */
export function writeReleaseSoon(db: Database, releaseId: string): void {
  queueReleaseOwnedWrite(db, releaseId, () => void flushOwnedWritesLive(db));
}

const g = globalThis as typeof globalThis & { __boothOwnedWritesResumed?: boolean; __boothManagedCheck?: ManagedCopiesCheck | 'running' };

/** What the startup check did, for Sources: null before it ran, 'running' while it writes. */
export function managedCopiesCheck(): ManagedCopiesCheck | 'running' | null {
  return g.__boothManagedCheck ?? null;
}

/** At server start, once: managed copies that disagree with Booth are rewritten, along with anything left queued. */
export function resumeOwnedWritesOnce(db: Database): void {
  if (g.__boothOwnedWritesResumed) return;
  g.__boothOwnedWritesResumed = true;
  g.__boothManagedCheck = 'running';
  void checkManagedCopies(db, { writeTags, readTags, root: resolvedLibraryRoot() })
    .then((r) => {
      g.__boothManagedCheck = r;
      if (r.outOfDate || r.written || r.failed.length) console.log(`[owned-writes] at start: ${r.outOfDate} out of date, wrote ${r.written}, couldn’t write ${r.failed.length}`);
      for (const f of r.failed) console.warn(`[owned-writes] couldn’t write ${f.title}: ${f.error}`);
    })
    .catch((e) => {
      g.__boothManagedCheck = { checkedAt: new Date().toISOString(), outOfDate: 0, written: 0, skipped: 0, failed: [{ trackId: '', title: 'the check itself', error: e instanceof Error ? e.message : String(e) }] };
      console.error('[owned-writes] startup check failed:', e);
    });
}
