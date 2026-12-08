/**
 * A new-Mac restore wired to this Mac's folders, settings and runner: the
 * routes call these, and the server carries on a restore at start.
 */
import type { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { journalPath, playlistJournalPath } from '../backup/index';
import { startRestore } from '../backup/runner';
import { analysisDir } from '../analysis/store';
import { resolvedArtworkRoot } from '../library/artworkPath';
import { pendingPath } from '../db/pendingSwap';
import { env } from '../env';
import { existsSync } from 'node:fs';
import { CloudBackupError } from './client';
import { readRestoreState, restoreDir, restoreExtras, writeRestoreState } from './newMac';

export const liveDbPath = () => env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db');
export const liveDataDir = () => dirname(liveDbPath());
export const liveRestoreDir = () => restoreDir(liveDataDir());
export const liveLogs = () => ({ annotations: journalPath(), playlists: playlistJournalPath() });

/** Every file the restored library knows that Booth Cloud holds and isn't back yet (excluded ones too). */
export function newMacFileIds(db: Database): string[] {
  return (db.prepare(`SELECT f.id FROM audio_file f JOIN cloud_file c ON c.file_id = f.id WHERE f.present = 0 ORDER BY f.path`).all() as { id: string }[]).map((r) => r.id);
}

/**
 * Start (or carry on) bringing the files back once the restored library is
 * this Mac's database. The restore is done, and syncs resume, when a run
 * finishes with nothing failed. False when nothing was started.
 */
export function carryOnNewMacRestore(db: Database): boolean {
  const dir = liveRestoreDir();
  const st = readRestoreState(dir);
  if (st?.phase !== 'files') return false;
  // The swap didn't happen (this Mac had a library): nothing to restore into.
  if (existsSync(pendingPath(liveDbPath()))) return false;
  let extrasBlocked = false;
  return startRestore(db, {
    kind: 'new_mac',
    fileIds: () => newMacFileIds(db),
    before: async (deps) => {
      try {
        const x = await restoreExtras(db, { client: deps.client, keys: deps.keys, roots: { artwork: resolvedArtworkRoot(), analysis: analysisDir() } });
        if (x.restored || x.failed) console.log(`[restore] Booth-made files: ${x.restored} restored, ${x.failed} failed`);
      } catch (e) {
        // The files' run meets the same refusal and records it where the screen shows it.
        if (!(e instanceof CloudBackupError && e.code === 'allowance')) throw e;
        extrasBlocked = true;
        console.log(`[restore] Booth-made files not restored: ${e.message}`);
      }
    },
    onDone: (r) => {
      if (r.state === 'done' && r.failed.length === 0 && !extrasBlocked) writeRestoreState(dir, { ...st, phase: 'done' });
    },
  });
}
