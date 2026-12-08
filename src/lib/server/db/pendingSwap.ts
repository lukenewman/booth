import { Database } from 'bun:sqlite';
import { existsSync, renameSync, rmSync } from 'node:fs';

/**
 * A restored library waiting to become this Mac's database (BOO-126). It is
 * swapped in at the next start, before the database opens, and only when the
 * current one holds no library (no files, no releases): a restore must never
 * replace a library someone has. The current database (with its WAL files) is
 * kept beside it as `.before-restore`.
 */
export const pendingPath = (dbPath: string) => `${dbPath}.restore-pending`;

function holdsLibrary(dbPath: string): boolean {
  if (!existsSync(dbPath)) return false;
  const db = new Database(dbPath, { readonly: true });
  try {
    for (const t of ['audio_file', 'release']) {
      if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t)) continue;
      if (db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get()) return true;
    }
    return false;
  } finally {
    db.close();
  }
}

export function applyPendingSwap(dbPath: string): 'swapped' | 'none' | 'refused' {
  const pending = pendingPath(dbPath);
  if (!existsSync(pending)) return 'none';
  if (holdsLibrary(dbPath)) {
    console.warn('[restore] a restored library is waiting, but this Mac already has one; it was left beside the database');
    return 'refused';
  }
  const aside = `${dbPath}.before-restore`;
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(aside + suffix, { force: true });
    if (existsSync(dbPath + suffix)) renameSync(dbPath + suffix, aside + suffix);
  }
  renameSync(pending, dbPath);
  console.log('[restore] the restored library is now this Mac’s database');
  return 'swapped';
}

export { holdsLibrary };
