import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ALREADY_IN_BOOTH, inboxSizes, isPartialDownloadDir, settleState } from './ingest';
import { pickStable, updateSeen } from './ingest_paths';

export interface DropCheck {
  checkedAt: string;
  /** Settled audio files an ingest pass would take now. */
  ready: number;
  /** The ready files and their sizes, as one string: changes when the set of ready files, or any of their sizes, changes. */
  readyKey: string;
  /** Audio files still settling (new, growing, empty), plus browser download folders not yet finished. */
  waiting: number;
  /** Zip files in the drop folder; Booth doesn't unpack them. */
  zips: number;
}

/**
 * A cheap look at the drop folder: no tags, no fingerprints, no database.
 *
 * It records the sizes it saw, and when it first saw them, in the same map
 * the ingest uses. A sync started because of this check therefore takes a file
 * on its first pass, but only once the size has held for the settle window:
 * the check itself never makes a file look settled.
 *
 * `failed` maps a path to its size when an import of it failed. Such a file
 * stays in the folder, so without this it would count as ready on every check
 * and start a sync each time. It counts again once its size changes.
 */
export function checkDrop(inboxRoot: string, failed: Map<string, number>, libraryRoot?: string): DropCheck {
  const current = inboxSizes(inboxRoot, libraryRoot ? [libraryRoot] : []);
  const now = settleState.now();
  const settled = pickStable(settleState.previous, current, now);
  settleState.previous = updateSeen(settleState.previous, current, now);
  const { zips, downloads } = countSpecial(inboxRoot);

  const readyPaths = settled.filter((path) => failed.get(path) !== current.get(path));
  const ready = readyPaths.length;
  return {
    checkedAt: new Date().toISOString(),
    ready,
    readyKey: readyPaths.map((path) => `${path}\0${current.get(path)}`).join('\n'),
    waiting: current.size - settled.length + downloads,
    zips,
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

/** Zip files (Booth doesn't unpack them) and browser download folders still being filled (the walker skips those). */
function countSpecial(root: string): { zips: number; downloads: number } {
  const out = { zips: 0, downloads: 0 };
  if (!existsSync(root)) return out;
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (isPartialDownloadDir(entry.name)) out.downloads++;
        else if (entry.name !== ALREADY_IN_BOOTH) walk(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.zip')) out.zips++;
    }
  };
  walk(root);
  return out;
}
