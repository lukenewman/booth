/**
 * Getting files back from Booth Cloud: one engine for both kinds of restore.
 *
 * Each file comes back from its `cloud_file` record: its audio object (or the
 * whole-file object) is downloaded and decrypted, its tag bytes are put back
 * around the audio, and the result must hash to the whole file's recorded
 * sha256 and, when one was recorded, give the same audio fingerprint. Only
 * then is it given its recorded modified time and renamed into place, so
 * nothing wrong is ever placed and a restored file doesn't look new to the
 * file list, the analysis queue or the backups.
 *
 * A file that fails is tried once more with fresh links. A file already at
 * its target with its recorded size and modified time counts as restored
 * (a stopped restore carries on by running again); anything else there is
 * left alone and reported. The rename and the row update happen under the
 * library lock, so a sync never sees half a placement; downloading and
 * checking happen outside it.
 */
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, utimes } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { ulid } from 'ulid';
import { withLibraryLock } from '../library/lock';
import { CloudBackupError, type CloudBackupClient } from './client';
import { decryptBytes, decryptPieces } from './format';
import type { LibraryKeys } from './keys';
import { parseTagObject, reassemble } from './split';

export interface RestoreDeps {
  client: CloudBackupClient;
  keys: LibraryKeys;
  fingerprint(path: string): Promise<string | null>;
  concurrency?: number;
}

export interface RestoreResult {
  state: 'done' | 'failed' | 'stopped';
  restored: number;
  skipped: number;
  bytes: number;
  failed: { fileId: string; path: string; error: string }[];
  error?: string;
}

type CloudFile = { audio_name: string; tags_name: string | null; whole: number; file_sha256: string; fingerprint: string | null; size: number; mtime_ms: number };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const ALREADY_THERE = 'something is already there';

/** Temp files sit beside the target and keep its extension, so ffmpeg reads them as what they are. */
export const partPath = (target: string) => `${target}.booth-part${extname(target)}`;

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

async function exists(path: string): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const s = await stat(path);
    return { size: s.size, mtimeMs: Math.floor(s.mtimeMs) };
  } catch {
    return null;
  }
}

async function download(client: CloudBackupClient, name: string): Promise<ReadableStream<Uint8Array>> {
  const url = (await client.downloadUrls([name])).get(name);
  if (!url) throw new Error('Booth Cloud doesn’t hold this file any more');
  return client.fetchObject(url);
}

/** Decrypt object `name` into `out`; throws (leaving a partial `out` for the caller to remove) on any damage. */
async function decryptTo(deps: RestoreDeps, name: string, out: string): Promise<void> {
  const fh = await open(out, 'w');
  try {
    for await (const piece of decryptPieces(deps.keys, name, await download(deps.client, name) as unknown as AsyncIterable<Uint8Array>)) await fh.write(piece);
  } finally {
    await fh.close();
  }
}

/**
 * Download, decrypt and reassemble file `fileId` into `out`, then check it
 * against its record. Throws on any mismatch, after removing what it wrote.
 * Verify uses it too.
 */
export async function fetchAndCheck(db: Database, deps: RestoreDeps, fileId: string, out: string): Promise<void> {
  const rec = db.prepare(`SELECT audio_name, tags_name, whole, file_sha256, fingerprint, size, mtime_ms FROM cloud_file WHERE file_id = ?`).get(fileId) as CloudFile | null;
  if (!rec) throw new Error('not in the Booth Cloud backup');
  const audioTmp = `${out}-audio`;
  try {
    if (rec.whole || !rec.tags_name) {
      await decryptTo(deps, rec.audio_name, out);
    } else {
      const enc = new Uint8Array(await new Response(await download(deps.client, rec.tags_name)).arrayBuffer());
      const tags = parseTagObject(await decryptBytes(deps.keys, rec.tags_name, enc));
      await decryptTo(deps, rec.audio_name, audioTmp);
      await reassemble(tags, audioTmp, out);
    }
    const size = (await stat(out)).size;
    if (size !== rec.size) throw new Error(`came back ${size} bytes, expected ${rec.size}`);
    if ((await sha256File(out)) !== rec.file_sha256) throw new Error('came back different from what was backed up');
    if (rec.fingerprint) {
      const fp = await deps.fingerprint(out);
      if (fp !== rec.fingerprint) throw new Error('its audio fingerprint doesn’t match');
    }
  } catch (e) {
    await rm(out, { force: true });
    throw e;
  } finally {
    await rm(audioTmp, { force: true });
  }
}

/** Run `work` over `items`, `n` at a time, stopping early when `stop` says so. */
async function pool<T>(items: T[], n: number, stop: () => boolean, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length && !stop()) await work(items[next++]);
  }));
}

/**
 * Restore `fileIds` to their `audio_file.path` (a new-Mac restore rewrites
 * those paths first). Records a `restore_run`.
 */
export async function restoreFiles(
  db: Database,
  deps: RestoreDeps,
  opts: { kind: 'missing' | 'new_mac'; fileIds: string[]; shouldStop?: () => boolean; onProgress?: () => void },
): Promise<RestoreResult> {
  const runId = ulid();
  const result: RestoreResult = { state: 'done', restored: 0, skipped: 0, bytes: 0, failed: [] };
  type Job = { fileId: string; path: string; rec: CloudFile };
  const jobs: Job[] = [];
  const fileStmt = db.prepare(`SELECT f.path, c.audio_name, c.tags_name, c.whole, c.file_sha256, c.fingerprint, c.size, c.mtime_ms
                                 FROM audio_file f LEFT JOIN cloud_file c ON c.file_id = f.id WHERE f.id = ?`);
  for (const fileId of opts.fileIds) {
    const r = fileStmt.get(fileId) as (CloudFile & { path: string }) | null;
    if (!r) continue;
    if (!r.audio_name) { result.failed.push({ fileId, path: r.path, error: 'not in the Booth Cloud backup' }); continue; }
    jobs.push({ fileId, path: r.path, rec: r });
  }
  db.prepare(`INSERT INTO restore_run (id, kind, files_total, bytes_total) VALUES (?, ?, ?, ?)`)
    .run(runId, opts.kind, jobs.length, jobs.reduce((n, j) => n + j.rec.size, 0));

  const progress = db.prepare(`UPDATE restore_run SET files_done = ?, bytes_done = ?, restored = ? WHERE id = ?`);
  let filesDone = 0;
  let bytesDone = 0;
  const tick = (bytes: number) => {
    filesDone++;
    bytesDone += bytes;
    progress.run(filesDone, bytesDone, result.restored, runId);
    opts.onProgress?.();
  };
  const markPresent = db.prepare(`UPDATE audio_file SET present = 1, missing_since = NULL WHERE id = ?`);
  // The analysis queue rounds modified times to nearest, everything else rounds down; a restored file has
  // a whole-millisecond time, so an analysis row of the original one millisecond up is brought in line.
  const alignAnalysis = db.prepare(
    `UPDATE file_analysis SET file_mtime_ms = ?1 WHERE file_id = ?2 AND file_size = ?3 AND file_mtime_ms IN (?1, ?1 + 1)`,
  );

  let stopped = false;
  const shouldStop = () => stopped || (stopped = !!opts.shouldStop?.());
  let fatal: unknown = null;

  async function one(job: Job): Promise<void> {
    const { fileId, path, rec } = job;
    const there = await exists(path);
    if (there) {
      if (there.size === rec.size && there.mtimeMs === rec.mtime_ms) {
        markPresent.run(fileId);
        result.skipped++;
      } else {
        result.failed.push({ fileId, path, error: ALREADY_THERE });
      }
      return;
    }
    try {
      await mkdir(dirname(path), { recursive: true });
    } catch (e) {
      result.failed.push({ fileId, path, error: `the folder can’t be made: ${message(e)}` });
      return;
    }
    const tmp = partPath(path);
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (shouldStop()) return;
      try {
        await fetchAndCheck(db, deps, fileId, tmp);
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        if (e instanceof CloudBackupError && e.code === 'allowance') { fatal = e; return; }
        if (e instanceof CloudBackupError && e.code === 'offline' && attempt === 1) fatal = e;
      }
    }
    if (lastError) {
      result.failed.push({ fileId, path, error: message(lastError) });
      return;
    }
    try {
      await utimes(tmp, new Date(), new Date(rec.mtime_ms));
      const placed = await withLibraryLock(async () => {
        if (await exists(path)) return false;
        await rename(tmp, path);
        db.transaction(() => {
          markPresent.run(fileId);
          alignAnalysis.run(rec.mtime_ms, fileId, rec.size);
        })();
        return true;
      });
      if (!placed) {
        result.failed.push({ fileId, path, error: ALREADY_THERE });
        return;
      }
      result.restored++;
      result.bytes += rec.size;
    } finally {
      await rm(tmp, { force: true });
    }
  }

  try {
    await pool(jobs, deps.concurrency ?? 3, () => shouldStop() || fatal !== null, async (job) => {
      try {
        await one(job);
      } catch (e) {
        result.failed.push({ fileId: job.fileId, path: job.path, error: message(e) });
      }
      tick(job.rec.size);
    });
    if (fatal) {
      result.state = 'failed';
      result.error = message(fatal);
    } else if (shouldStop()) {
      result.state = 'stopped';
    }
  } catch (e) {
    result.state = 'failed';
    result.error = message(e);
  }
  db.prepare(
    `UPDATE restore_run SET state = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), files_done = ?, bytes_done = ?, restored = ?, failed = ?, error = ? WHERE id = ?`,
  ).run(
    result.state, filesDone, bytesDone, result.restored,
    result.failed.length ? JSON.stringify({ count: result.failed.length, first: result.failed.slice(0, 50) }) : null,
    result.error ?? null, runId,
  );
  return result;
}

/** Files the library knows but can't find that Booth Cloud holds (excluded files aren't offered). */
export function missingInCloud(db: Database): { fileIds: string[]; files: number; releases: number; bytes: number } {
  const rows = db.prepare(
    `SELECT f.id, c.size, (SELECT t.release_id FROM source_link sl JOIN track t ON t.id = sl.entity_id
                            WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id LIMIT 1) AS release_id
       FROM audio_file f JOIN cloud_file c ON c.file_id = f.id
      WHERE f.present = 0 AND f.excluded = 0
      ORDER BY f.path`,
  ).all() as { id: string; size: number; release_id: string | null }[];
  return {
    fileIds: rows.map((r) => r.id),
    files: rows.length,
    releases: new Set(rows.map((r) => r.release_id).filter(Boolean)).size,
    bytes: rows.reduce((n, r) => n + r.size, 0),
  };
}

export interface RestoreRunStatus {
  kind: 'missing' | 'new_mac';
  state: string;
  startedAt: string;
  finishedAt: string | null;
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  restored: number;
  failed: number;
  error: string | null;
}

/** The newest restore run, for the panel and the restore screen. */
export function lastRestoreRun(db: Database, kind?: 'missing' | 'new_mac'): RestoreRunStatus | null {
  const r = db.prepare(
    `SELECT kind, state, started_at, finished_at, files_total, files_done, bytes_total, bytes_done, restored, failed, error
       FROM restore_run ${kind ? 'WHERE kind = ?' : ''} ORDER BY started_at DESC, id DESC LIMIT 1`,
  ).get(...(kind ? [kind] : [])) as Record<string, string | number | null> | null;
  if (!r) return null;
  return {
    kind: r.kind as RestoreRunStatus['kind'], state: r.state as string, startedAt: r.started_at as string, finishedAt: r.finished_at as string | null,
    filesTotal: r.files_total as number, filesDone: r.files_done as number, bytesTotal: r.bytes_total as number, bytesDone: r.bytes_done as number,
    restored: r.restored as number, failed: r.failed ? (JSON.parse(r.failed as string) as { count: number }).count : 0, error: r.error as string | null,
  };
}
