import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ALREADY_IN_BOOTH, inboxSizes, inboxZipSizes, isPartialDownloadDir, settleState } from './ingest';
import { pickStable, updateSeen } from './ingest_paths';
import { isStuck, stuckZips, type StuckZip } from './zip_drop';

export interface DropCheck {
  checkedAt: string;
  /** Settled audio files and zips an ingest pass would take now. */
  ready: number;
  /** The ready files and their sizes, as one string: changes when the set of ready files, or any of their sizes, changes. */
  readyKey: string;
  /** Audio files and zips still settling (new, growing, empty), plus browser download folders not yet finished. */
  waiting: number;
  /** Zips that stay in the drop folder, with why (damaged, password-protected, tracks that failed). */
  stuck: StuckZip[];
}

/**
 * A cheap look at the drop folder: no tags, no fingerprints, no database.
 *
 * It records the sizes it saw, and when it first saw them, in the same map
 * the ingest uses. A sync started because of this check therefore takes a file
 * on its first pass, but only once the size has held for the settle window:
 * the check itself never makes a file look settled. Zips settle the same way,
 * in a map of their own.
 *
 * `failed` maps a path to its size when an import of it failed. Such a file
 * stays in the folder, so without this it would count as ready on every check
 * and start a sync each time. It counts again once its size changes. A zip
 * that stays has its own memory (`isStuck`), which forgets it once it changes.
 */
export function checkDrop(inboxRoot: string, failed: Map<string, number>, libraryRoot?: string): DropCheck {
  const skip = libraryRoot ? [libraryRoot] : [];
  const current = inboxSizes(inboxRoot, skip);
  const zips = inboxZipSizes(inboxRoot, skip);
  const now = settleState.now();
  const settled = pickStable(settleState.previous, current, now);
  settleState.previous = updateSeen(settleState.previous, current, now);
  const stuckPaths = new Set([...zips.keys()].filter(isStuck));
  const settledZips = pickStable(settleState.zips, zips, now).filter((z) => !stuckPaths.has(z));
  settleState.zips = updateSeen(settleState.zips, zips, now);
  const downloads = countDownloads(inboxRoot);

  const readyPaths = [...settled.filter((path) => failed.get(path) !== current.get(path)), ...settledZips];
  const sizeOf = (path: string) => current.get(path) ?? zips.get(path);
  return {
    checkedAt: new Date().toISOString(),
    ready: readyPaths.length,
    readyKey: readyPaths.map((path) => `${path}\0${sizeOf(path)}`).join('\n'),
    waiting: current.size - settled.length + (zips.size - settledZips.length - stuckPaths.size) + downloads,
    stuck: stuckZips(inboxRoot),
  };
}

/** Stat each path from an ingest report that is still there, for `checkDrop`'s `failed`. */
export function failedFromReport(failed: { path: string }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const { path } of failed) {
    try {
      out.set(path, statSync(path).size);
    } catch {
      // Gone since the report: nothing to hold back.
    }
  }
  return out;
}

/** Browser download folders still being filled (the walker skips those). */
function countDownloads(root: string): number {
  let n = 0;
  if (!existsSync(root)) return n;
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isDirectory()) continue;
      if (isPartialDownloadDir(entry.name)) n++;
      else if (entry.name !== ALREADY_IN_BOOTH) walk(join(dir, entry.name));
    }
  };
  walk(root);
  return n;
}
