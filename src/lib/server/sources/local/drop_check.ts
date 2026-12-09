import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ALREADY_IN_BOOTH, inboxSizes, settleState } from './ingest';
import { pickStable } from './ingest_paths';

export interface DropCheck {
  checkedAt: string;
  /** Settled audio files an ingest pass would take now. */
  ready: number;
  /** Audio files still settling (new, growing or empty). */
  waiting: number;
  /** Zip files in the drop folder; Booth doesn't unpack them. */
  zips: number;
}

/**
 * A cheap look at the drop folder: no tags, no fingerprints, no database.
 *
 * It records the sizes it saw in the same map the ingest uses, so a sync
 * started because of this check finds those files already settled and takes
 * them on its first pass.
 *
 * `failed` maps a path to its size when an import of it failed. Such a file
 * stays in the folder, so without this it would count as ready on every check
 * and start a sync each time. It counts again once its size changes.
 */
export function checkDrop(inboxRoot: string, failed: Map<string, number>, libraryRoot?: string): DropCheck {
  const current = inboxSizes(inboxRoot, libraryRoot ? [libraryRoot] : []);
  const settled = pickStable(settleState.previous, current);
  settleState.previous = current;

  const ready = settled.filter((path) => failed.get(path) !== current.get(path)).length;
  return {
    checkedAt: new Date().toISOString(),
    ready,
    waiting: current.size - settled.length,
    zips: countZips(inboxRoot),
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

function countZips(root: string): number {
  if (!existsSync(root)) return 0;
  let count = 0;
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
        if (entry.name !== ALREADY_IN_BOOTH) walk(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.zip')) count++;
    }
  };
  walk(root);
  return count;
}
