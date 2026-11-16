import type { Database } from 'bun:sqlite';
import { resolvedLibraryRoot } from '../sources/local/ingest_env';
import { flushOwnedWrites, queueMissingReleaseKeys, queueOwnedWrite, queueReleaseOwnedWrite } from './ownedWrites';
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

const g = globalThis as typeof globalThis & { __boothOwnedWritesResumed?: boolean };

/** At server start, once: copies made before the release key existed get one, and anything left queued is written. */
export function resumeOwnedWritesOnce(db: Database): void {
  if (g.__boothOwnedWritesResumed) return;
  g.__boothOwnedWritesResumed = true;
  const n = queueMissingReleaseKeys(db);
  if (n) console.log(`[owned-writes] ${n} managed cop${n === 1 ? 'y needs' : 'ies need'} a release key`);
  void flushOwnedWritesLive(db);
}
