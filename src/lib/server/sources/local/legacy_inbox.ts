import { existsSync, mkdirSync, readdirSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { moveFile } from './ingest';
import { dedupePath } from './ingest_paths';

/** Where the drop folder used to live, before it moved to ~/Music/Booth/Add to Library. */
export const LEGACY_INBOX_ROOT = join(homedir(), '.booth', 'inbox');

/**
 * Move everything left in the old drop folder into the new one, keeping
 * relative paths. Every file moves, audio or not, so a waiting zip isn't lost.
 * Never overwrites. Returns how many files moved.
 */
export function moveLegacyInbox(legacyRoot: string, inboxRoot: string): number {
  if (resolve(legacyRoot) === resolve(inboxRoot) || !existsSync(legacyRoot)) return 0;
  let moved = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        try {
          rmdirSync(path);
        } catch {
          // Something is still in there (unreadable, or a file that failed to move).
        }
      } else if (entry.isFile()) {
        const target = dedupePath(join(inboxRoot, relative(legacyRoot, path)), existsSync);
        mkdirSync(dirname(target), { recursive: true });
        moveFile(path, target);
        moved++;
      }
    }
  };
  walk(legacyRoot);
  return moved;
}
