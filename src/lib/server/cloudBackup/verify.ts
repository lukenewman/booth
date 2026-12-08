/**
 * "Verify backup" for Booth Cloud. The cloud can't unlock anything, so it
 * can't test a restore itself; the Mac downloads objects through the same
 * path a restore uses (decrypt, put the tags back, check the whole file's
 * sha256 and fingerprint) without placing anything, and checks the newest
 * database snapshot with SQLite's integrity check.
 *
 * By default it checks a rotating sample: each file falls in one of twelve
 * buckets by a hash of its id, and the bucket matching this ISO week (mod 12)
 * is checked, so the whole library is covered about every three months, far
 * inside B2's free download allowance. "Check everything" ignores buckets.
 */
import { Database, type Database as Db } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { ulid } from 'ulid';
import type { BackupResult } from '../backup/library';
import { CloudBackupError } from './client';
import { decryptBytes } from './format';
import { fetchAndCheck, type RestoreDeps } from './restore';

export const SNAPSHOT_FAILED = 'The newest database snapshot didn’t pass its check.';
const BUCKETS = 12;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

export function inSample(fileId: string, now: Date): boolean {
  const bucket = parseInt(createHash('sha256').update(fileId).digest('hex').slice(0, 8), 16) % BUCKETS;
  return bucket === isoWeek(now) % BUCKETS;
}

export async function verifyCloudBackup(
  db: Db,
  deps: RestoreDeps,
  opts: { destinationId: string; mode: 'sample' | 'all'; now?: Date; shouldStop?: () => boolean; onProgress?: () => void },
): Promise<BackupResult> {
  const now = opts.now ?? new Date();
  const runId = ulid();
  const files = (db.prepare(
    `SELECT c.file_id, f.path, c.size FROM cloud_file c JOIN audio_file f ON f.id = c.file_id ORDER BY f.path`,
  ).all() as { file_id: string; path: string; size: number }[]).filter((r) => opts.mode === 'all' || inSample(r.file_id, now));
  db.prepare(`INSERT INTO backup_run (id, destination_id, verify, files_total, bytes_total) VALUES (?, ?, 1, ?, ?)`)
    .run(runId, opts.destinationId, files.length, files.reduce((n, r) => n + r.size, 0));
  const result: BackupResult = { state: 'done', filesCopied: 0, filesSkipped: 0, filesMoved: 0, filesChecked: 0, bytesCopied: 0, failed: [] };
  const progress = db.prepare(`UPDATE backup_run SET files_done = ?, bytes_done = ?, files_checked = ? WHERE id = ?`);
  const scratch = mkdtempSync(join(tmpdir(), 'booth-cloud-verify-'));
  let bytesDone = 0, done = 0;
  try {
    for (const r of files) {
      if (opts.shouldStop?.()) { result.state = 'stopped'; break; }
      const out = join(scratch, `check${extname(r.path)}`);
      try {
        await fetchAndCheck(db, deps, r.file_id, out);
        result.filesChecked++;
      } catch (e) {
        if (e instanceof CloudBackupError && (e.code === 'offline' || e.code === 'allowance')) throw e;
        result.failed.push({ path: r.path, error: message(e) });
      } finally {
        rmSync(out, { force: true });
      }
      done++;
      bytesDone += r.size;
      progress.run(done, bytesDone, result.filesChecked, runId);
      opts.onProgress?.();
    }
    if (result.state === 'done') {
      const newest = (await deps.client.snapshots())[0];
      if (newest) {
        try {
          const url = (await deps.client.downloadUrls([newest.name])).get(newest.name);
          if (!url) throw new Error('not held');
          const enc = new Uint8Array(await new Response(await deps.client.fetchObject(url)).arrayBuffer());
          const path = join(scratch, 'snapshot.db');
          writeFileSync(path, Bun.gunzipSync(await decryptBytes(deps.keys, newest.name, enc) as Uint8Array<ArrayBuffer>));
          const check = new Database(path, { readonly: true });
          try {
            if ((check.prepare(`PRAGMA integrity_check`).get() as { integrity_check: string }).integrity_check !== 'ok') throw new Error('integrity check');
          } finally {
            check.close();
          }
        } catch (e) {
          if (e instanceof CloudBackupError && (e.code === 'offline' || e.code === 'allowance')) throw e;
          result.state = 'failed';
          result.error = SNAPSHOT_FAILED;
        }
      }
    }
  } catch (e) {
    result.state = 'failed';
    result.error = message(e);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  db.prepare(
    `UPDATE backup_run SET state = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), files_done = ?, bytes_done = ?, files_checked = ?, failed = ?, error = ? WHERE id = ?`,
  ).run(
    result.state, done, bytesDone, result.filesChecked,
    result.failed.length ? JSON.stringify({ count: result.failed.length, first: result.failed.slice(0, 50) }) : null,
    result.error ?? null, runId,
  );
  return result;
}
