import type { Database } from 'bun:sqlite';
import { statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { audioFingerprint } from '../library/fingerprint';
import { listFolderSources } from '../library/folders';
import { resolvedInboxRoot, resolvedKeptRoot, resolvedLibraryRoot } from '../sources/local/ingest_env';
import { backupStatus, getDestination, listDestinations, markInterruptedRuns, MUSIC_APP_PLACE, namePlaces, recordFailedRun, runLibraryBackup, type BackupDeps, type BackupResult, type CloudDestinationState, type Place } from './library';
import { runCloudBackup } from '../cloudBackup/run';
import { cloudBackupState, liveCloudBackupDeps, liveRestoreDeps, PAUSED_MESSAGE, UNREACHABLE_MESSAGE } from '../cloudBackup/live';
import { verifyCloudBackup } from '../cloudBackup/verify';
import { missingInCloud, restoreFiles, type RestoreDeps, type RestoreResult } from '../cloudBackup/restore';

/**
 * The server's backups, one destination at a time, in the background, with
 * the real copy, fingerprint and snapshot. "Back up all" queues every
 * connected destination, Booth Cloud included. The API starts, stops and
 * polls it. A cloud destination that can't run (key missing, cloud out of
 * reach) records a failed run and the others carry on.
 */

// On globalThis, not module variables: the dev server reloads this module
// when code changes, and a reloaded copy must still see the run in flight
// (and reach it with Stop) rather than start a second one.
type RunnerState = { running: Promise<BackupResult> | null; stopRequested: boolean; recovered: boolean };
const g = globalThis as typeof globalThis & { __boothBackup?: RunnerState };
const state: RunnerState = (g.__boothBackup ??= { running: null, stopRequested: false, recovered: false });

/** Places the music lives: a destination inside one is refused, one on the same disk is flagged. */
export function libraryRoots(db: Database): string[] {
  return [join(homedir(), 'Music'), resolvedLibraryRoot(), resolvedInboxRoot(), resolvedKeptRoot(), join(homedir(), '.booth'), ...listFolderSources(db).map((f) => f.path)];
}

/**
 * The places copies are kept under, most specific first: Booth's own folders,
 * Music.app's media folder (as "Apple Music"), then folder sources in the order they were added
 * (so adding a folder never renames an earlier one's copies).
 */
export function backupPlaces(db: Database): Place[] {
  // Handed-over originals keep their own place, so moving them there doesn't copy them again under "Other".
  const fixed: Place[] = [{ name: 'Booth', path: resolvedLibraryRoot() }, { name: 'Booth Inbox', path: resolvedInboxRoot() }, { name: 'Kept Originals', path: resolvedKeptRoot() }, MUSIC_APP_PLACE];
  return [...fixed, ...namePlaces(listFolderSources(db), [...fixed.map((f) => f.name), 'Other'])];
}

/** Once per server: a run the last process didn't finish is marked stopped, not left running. */
export function recoverOnce(db: Database): void {
  if (state.recovered) return;
  state.recovered = true;
  if (!state.running) markInterruptedRuns(db);
}

function realDeps(db: Database): BackupDeps {
  return {
    fingerprint: audioFingerprint,
    snapshotDb: (to) => db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`),
    freeBytes: (dir) => {
      const s = statfsSync(dir);
      return Number(s.bavail) * Number(s.bsize);
    },
  };
}

export function isBackupRunning(): boolean {
  return state.running !== null;
}

/**
 * Back up to `destinationIds` in turn (every connected one when omitted),
 * unless backups are already going. Returns false when they were. Stop ends
 * the current one and skips the rest.
 */
export function startBackup(db: Database, opts: { destinationIds?: string[]; verify?: boolean | 'all' } = {}): boolean {
  recoverOnce(db);
  if (state.running) return false;
  state.stopRequested = false;
  const ids = opts.destinationIds ?? listDestinations(db, { libraryRoots: [], cloud: cloudBackupState() }).filter((d) => d.online).map((d) => d.id);
  state.running = (async () => {
    let last: BackupResult = { state: 'done', filesCopied: 0, filesSkipped: 0, filesMoved: 0, filesChecked: 0, bytesCopied: 0, failed: [] };
    for (const destinationId of ids) {
      if (state.stopRequested) break;
      try {
        if (getDestination(db, destinationId)?.kind === 'cloud') {
          last = opts.verify ? await cloudVerify(db, destinationId, opts.verify === 'all' ? 'all' : 'sample') : await cloudRun(db, destinationId);
          continue;
        }
        last = await runLibraryBackup(db, realDeps(db), { destinationId, places: backupPlaces(db), verify: !!opts.verify, shouldStop: () => state.stopRequested });
      } catch (e) {
        // One destination's trouble never keeps the next from backing up.
        console.warn(`[backup] ${destinationId} failed:`, e);
        continue;
      }
      console.log(`[backup] ${destinationId} ${last.state}: ${last.filesCopied} copied, ${last.filesMoved} moved, ${last.filesChecked} checked, ${last.filesSkipped} already there, ${last.failed.length} failed${last.error ? ` — ${last.error}` : ''}`);
    }
    return last;
  })()
    .catch((e) => {
      console.warn('[backup] run failed:', e);
      throw e;
    })
    .finally(() => { state.running = null; });
  state.running.catch(() => {});
  return true;
}

async function cloudRun(db: Database, destinationId: string): Promise<BackupResult> {
  const deps = await liveCloudBackupDeps(db);
  if (deps === 'needs_code' || deps === 'offline') {
    const error = deps === 'needs_code' ? PAUSED_MESSAGE : (cloudBackupState().problem ?? UNREACHABLE_MESSAGE);
    recordFailedRun(db, destinationId, error);
    console.log(`[backup] Booth Cloud not backed up: ${error}`);
    return { state: 'failed', filesCopied: 0, filesSkipped: 0, filesMoved: 0, filesChecked: 0, bytesCopied: 0, failed: [], error };
  }
  const r = await runCloudBackup(db, deps, { destinationId, shouldStop: () => state.stopRequested });
  console.log(`[backup] Booth Cloud ${r.state}: ${r.audioUploaded} audio, ${r.tagsUploaded} tags, ${r.extrasUploaded} Booth files uploaded (${(r.bytesUploaded / 1e6).toFixed(1)} MB), ${r.filesSkipped} already there, ${r.changedWhileReading} changed while reading, ${r.failed.length} failed${r.error ? ` — ${r.error}` : ''}`);
  return r;
}

/** Download and check a sample of what Booth Cloud holds (or all of it), placing nothing. */
async function cloudVerify(db: Database, destinationId: string, mode: 'sample' | 'all'): Promise<BackupResult> {
  const deps = await liveRestoreDeps();
  if (deps === 'needs_code' || deps === 'offline') {
    const error = deps === 'needs_code' ? PAUSED_MESSAGE : UNREACHABLE_MESSAGE;
    recordFailedRun(db, destinationId, error);
    return { state: 'failed', filesCopied: 0, filesSkipped: 0, filesMoved: 0, filesChecked: 0, bytesCopied: 0, failed: [], error };
  }
  const r = await verifyCloudBackup(db, deps, { destinationId, mode, shouldStop: () => state.stopRequested });
  console.log(`[backup] Booth Cloud verify (${mode}) ${r.state}: ${r.filesChecked} checked, ${r.failed.length} failed${r.error ? ` — ${r.error}` : ''}`);
  return r;
}

const CLOUD_EVERY_MS = 60 * 60_000;

/**
 * After a sync: back up to Booth Cloud if it's on and reachable, the library
 * has something it doesn't hold, its last run started an hour or more ago,
 * and no backup is going. True when it started one.
 */
export function maybeCloudBackup(
  db: Database,
  now: Date = new Date(),
  deps: { start?: (db: Database, ids: string[]) => boolean; state?: () => CloudDestinationState } = {},
): boolean {
  const cloudState = (deps.state ?? cloudBackupState)();
  if (!cloudState.online) return false;
  if (isBackupRunning() || db.prepare(`SELECT 1 FROM backup_run WHERE state = 'running'`).get()) return false;
  const dest = backupStatus(db, { cloud: cloudState, now }).destinations.find((d) => d.destination.kind === 'cloud');
  if (!dest || dest.filesToCopy === 0) return false;
  const last = db.prepare(`SELECT started_at FROM backup_run WHERE destination_id = ? ORDER BY started_at DESC LIMIT 1`).get(dest.destination.id) as { started_at: string } | null;
  if (last && now.getTime() - Date.parse(last.started_at) < CLOUD_EVERY_MS) return false;
  return (deps.start ?? ((d, ids) => startBackup(d, { destinationIds: ids })))(db, [dest.destination.id]);
}

/**
 * Restore from Booth Cloud in the background, in the same one-at-a-time slot
 * as backups (a backup and a restore never run together; Stop stops either).
 * `fileIds` defaults to every missing file the cloud holds; `before` runs first
 * (a new-Mac restore brings Booth-made files back there). False when
 * something is already running. `onDone` sees the result (a new-Mac restore
 * marks itself finished there).
 */
export function startRestore(
  db: Database,
  opts: { kind: 'missing' | 'new_mac'; fileIds?: () => string[]; before?: (deps: RestoreDeps) => Promise<void>; onDone?: (r: RestoreResult) => void },
  deps: { restoreDeps?: () => Promise<RestoreDeps | 'needs_code' | 'offline'> } = {},
): boolean {
  recoverOnce(db);
  if (state.running) return false;
  state.stopRequested = false;
  state.running = (async (): Promise<BackupResult> => {
    const empty: BackupResult = { state: 'failed', filesCopied: 0, filesSkipped: 0, filesMoved: 0, filesChecked: 0, bytesCopied: 0, failed: [] };
    const rdeps = await (deps.restoreDeps ?? liveRestoreDeps)();
    if (rdeps === 'needs_code' || rdeps === 'offline') {
      const error = rdeps === 'needs_code' ? PAUSED_MESSAGE : UNREACHABLE_MESSAGE;
      console.log(`[restore] not started: ${error}`);
      return { ...empty, error };
    }
    await opts.before?.(rdeps);
    const r = await restoreFiles(db, rdeps, { kind: opts.kind, fileIds: opts.fileIds?.() ?? missingInCloud(db).fileIds, shouldStop: () => state.stopRequested });
    console.log(`[restore] ${opts.kind} ${r.state}: ${r.restored} restored, ${r.skipped} already there, ${r.failed.length} failed${r.error ? ` — ${r.error}` : ''}`);
    opts.onDone?.(r);
    return { ...empty, state: r.state, filesCopied: r.restored, filesSkipped: r.skipped, bytesCopied: r.bytes, failed: r.failed.map((f) => ({ path: f.path, error: f.error })), error: r.error };
  })()
    .catch((e) => {
      console.warn('[restore] failed:', e);
      throw e;
    })
    .finally(() => { state.running = null; });
  state.running.catch(() => {});
  return true;
}

export function stopBackup(): void {
  state.stopRequested = true;
}
