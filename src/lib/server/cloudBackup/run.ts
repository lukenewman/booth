/**
 * A backup run to Booth Cloud, the cloud counterpart of the folder runner.
 *
 * It protects the same files (the library's file list) and records into
 * `backup_item` the same way, so status and "releases not backed up" don't
 * care which kind of destination it is. What goes up, in order:
 *
 *  1. each file's audio bytes, once per distinct recording (`a/`, or `w/` for
 *     a file the splitter keeps whole), and its tag bytes (`t/`), named by
 *     keyed hashes so a retag uploads only a new tag object;
 *  2. Booth-made files (cover art, analysis) as `f/` objects;
 *  3. the history logs (`log/<id>-a`, `-p`), then the database snapshot
 *     (`db/<id>`), so a listed snapshot always has its logs;
 *  4. the used-list: every name `cloud_file` and `cloud_extra` hold. A
 *     `cloud_file` row goes only when the library forgets its file, so
 *     missing and excluded files stay in use.
 *
 * A run starts with the cloud's audit; an answer that storage looks empty
 * ends it before anything is uploaded (a wrong bucket or key is likelier than
 * a lost backup, and carrying on would upload the whole library into it).
 *
 * Files are hashed in one pass each (audio and whole-file sha256 together),
 * in batches, so uploading starts before the whole library is read. A file
 * that changes while it's read, or before its upload completes, is skipped
 * this run; a content name must never be completed over different bytes.
 *
 * A part upload is recorded in `cloud_upload` before its first part goes up,
 * with the salt it encrypts under. The next run resumes it only if the file's
 * current layout puts the bytes in the same place and they hash the same;
 * otherwise it aborts it and starts over with a fresh salt, because the same
 * salt over different bytes reuses AES-GCM nonces.
 */
import type { Database } from 'bun:sqlite';
import { Database as SqliteDatabase } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { open, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ulid } from 'ulid';
import { encryptedSize, PIECE_SIZE } from '../../cloudBackupProtocol';
import { BackupError, getDestination, libraryFiles, type BackupResult, type LibraryFile, type Place } from '../backup/library';
import { stripLocalOnly } from '../cloud/snapshotStrip';
import { CloudBackupError, type CloudBackupClient, type EncryptPart } from './client';
import { encryptPieces, newSalt } from './format';
import { logName, objectName, snapshotName, type LibraryKeys } from './keys';
import { hashLayout, hashSpan, layoutOf, tagObject, type Layout } from './split';

export interface CloudBackupDeps {
  client: CloudBackupClient;
  keys: LibraryKeys;
  /** Write a consistent copy of the database to `to` (VACUUM INTO). */
  snapshotDb(to: string): void;
  logs: { annotations: string; playlists: string };
  extraRoots: { artwork: string; analysis: string };
  places: Place[];
  concurrency?: number;
  /** tests: called after a file's hashing pass, before its upload */
  afterHash?(path: string): Promise<void>;
}

export interface CloudBackupResult extends BackupResult {
  bytesUploaded: number;
  audioUploaded: number;
  tagsUploaded: number;
  extrasUploaded: number;
  changedWhileReading: number;
  /** From the used-list: objects that just stopped being used, and ones back in use. */
  nowUnused: number;
  backInUse: number;
}

export const STORAGE_EMPTY_MESSAGE = 'Booth Cloud’s storage looks empty; nothing was uploaded.';
const BATCH = 100;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

type Recorded = { audio_name: string; tags_name: string | null; whole: number; audio_sha256: string; file_sha256: string; size: number; mtime_ms: number };
type Planned = {
  file: LibraryFile; size: number; mtimeMs: number; layout: Layout;
  audioName: string; tagsName: string | null; audioSha256: string; fileSha256: string;
};
type UploadRow = { name: string; upload_id: string; salt: Uint8Array; size: number; source: string };

/** Encrypted parts of `length` bytes of `path` from `start`, read with positioned reads. */
function fileEncrypter(keys: LibraryKeys, name: string, salt: Uint8Array, path: string, start: number, length: number): EncryptPart {
  return (from, to) => (async function* () {
    const fh = await open(path, 'r');
    try {
      const at = from * PIECE_SIZE;
      const len = Math.min(to * PIECE_SIZE, length) - at;
      const buf = new Uint8Array(Math.max(0, len));
      let got = 0;
      while (got < buf.length) {
        const { bytesRead } = await fh.read(buf, got, buf.length - got, start + at + got);
        if (bytesRead === 0) throw new Error('the file shrank while it was being uploaded');
        got += bytesRead;
      }
      yield* encryptPieces(keys, name, salt, buf, { fromPiece: from, toPiece: to, totalLength: length });
    } finally {
      await fh.close();
    }
  })();
}

function bytesEncrypter(keys: LibraryKeys, name: string, plain: Uint8Array): EncryptPart {
  const salt = newSalt();
  return (from, to) => encryptPieces(keys, name, salt, plain.subarray(from * PIECE_SIZE, Math.min(to * PIECE_SIZE, plain.length)), { fromPiece: from, toPiece: to, totalLength: plain.length });
}

async function statOf(path: string): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const s = await stat(path);
    return { size: s.size, mtimeMs: Math.floor(s.mtimeMs) };
  } catch {
    return null;
  }
}

/** Files under `root`, relative paths, skipping dotfiles and dot-folders. Null when the root can't be read. */
async function walk(root: string): Promise<string[] | null> {
  const out: string[] = [];
  async function go(dir: string): Promise<void> {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) await go(p);
      else if (e.isFile()) out.push(relative(root, p));
    }
  }
  try {
    await go(root);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return null;
  }
  return out;
}

/** Run `work` over `items`, `n` at a time, stopping early when `stop` says so. */
async function pool<T>(items: T[], n: number, stop: () => boolean, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length && !stop()) await work(items[next++]);
  }));
}

export async function runCloudBackup(
  db: Database,
  deps: CloudBackupDeps,
  opts: { destinationId: string; shouldStop?: () => boolean; onProgress?: () => void },
): Promise<CloudBackupResult> {
  const dest = getDestination(db, opts.destinationId);
  if (!dest) throw new BackupError('No such backup destination.');
  if (dest.kind !== 'cloud') throw new BackupError('That destination is a folder, not Booth Cloud.');
  const { client, keys } = deps;
  const runId = ulid();
  db.prepare(`INSERT INTO backup_run (id, destination_id, verify) VALUES (?, ?, 0)`).run(runId, dest.id);
  const result: CloudBackupResult = {
    state: 'done', filesCopied: 0, filesSkipped: 0, filesMoved: 0, filesChecked: 0, bytesCopied: 0, failed: [],
    bytesUploaded: 0, audioUploaded: 0, tagsUploaded: 0, extrasUploaded: 0, changedWhileReading: 0, nowUnused: 0, backInUse: 0,
  };
  const finish = (state: BackupResult['state'], error?: string) => {
    result.state = state;
    if (error) result.error = error;
    db.prepare(
      `UPDATE backup_run SET state = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), files_done = ?, bytes_done = ?,
         files_copied = ?, failed = ?, error = ? WHERE id = ?`,
    ).run(
      state, result.filesCopied + result.filesSkipped, result.bytesCopied, result.filesCopied,
      result.failed.length ? JSON.stringify({ count: result.failed.length, first: result.failed.slice(0, 50) }) : null,
      error ?? null, runId,
    );
    return result;
  };
  let stopped = false;
  const shouldStop = () => stopped || (stopped = !!opts.shouldStop?.());
  /** Errors that end the whole run rather than one file. */
  const fatal = (e: unknown) => e instanceof CloudBackupError && ['detached', 'no_storage', 'storage_empty'].includes(e.code);

  try {
    try {
      await client.audit();
    } catch (e) {
      if (e instanceof CloudBackupError && e.code === 'storage_empty') return finish('failed', STORAGE_EMPTY_MESSAGE);
      throw e;
    }

    // --- 1. library files ---------------------------------------------------------------
    const recordedStmt = db.prepare(`SELECT audio_name, tags_name, whole, audio_sha256, file_sha256, size, mtime_ms FROM cloud_file WHERE file_id = ?`);
    const recordFile = db.prepare(
      `INSERT INTO cloud_file (file_id, audio_name, tags_name, whole, audio_sha256, file_sha256, fingerprint, size, mtime_ms, backed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT (file_id) DO UPDATE SET audio_name = excluded.audio_name, tags_name = excluded.tags_name, whole = excluded.whole,
         audio_sha256 = excluded.audio_sha256, file_sha256 = excluded.file_sha256, fingerprint = excluded.fingerprint,
         size = excluded.size, mtime_ms = excluded.mtime_ms, backed_at = excluded.backed_at`,
    );
    const recordItem = db.prepare(
      `INSERT INTO backup_item (destination_id, file_id, fingerprint, sha256, size, mtime_ms, dest_path, backed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT (destination_id, file_id) DO UPDATE SET fingerprint = excluded.fingerprint, sha256 = excluded.sha256,
         size = excluded.size, mtime_ms = excluded.mtime_ms, dest_path = excluded.dest_path, backed_at = excluded.backed_at`,
    );
    const progress = db.prepare(`UPDATE backup_run SET files_done = ?, bytes_done = ? WHERE id = ?`);
    const record = (file: LibraryFile, r: Omit<Recorded, 'whole'> & { whole: boolean }) => {
      db.transaction(() => {
        recordFile.run(file.id, r.audio_name, r.tags_name, r.whole ? 1 : 0, r.audio_sha256, r.file_sha256, file.fingerprint, r.size, r.mtime_ms);
        recordItem.run(dest.id, file.id, file.fingerprint, r.file_sha256, r.size, r.mtime_ms, r.audio_name);
      })();
    };
    let bytesDone = 0;
    const tick = (bytes: number) => {
      bytesDone += bytes;
      progress.run(result.filesCopied + result.filesSkipped, bytesDone, runId);
      opts.onProgress?.();
    };

    // Which files changed since they were recorded: a stat each, nothing read.
    type Fresh = { file: LibraryFile; rec: Recorded; size: number; mtimeMs: number };
    const fresh: Fresh[] = [];
    const work: { file: LibraryFile; size: number; mtimeMs: number }[] = [];
    for (const file of libraryFiles(db)) {
      const st = await statOf(file.path);
      if (!st) { result.failed.push({ path: file.path, error: 'the file can’t be read' }); continue; }
      const rec = recordedStmt.get(file.id) as Recorded | null;
      if (rec && rec.size === st.size && rec.mtime_ms === st.mtimeMs) fresh.push({ file, rec, ...st });
      else work.push({ file, ...st });
    }
    // Recorded files whose objects the cloud no longer holds (its audit dropped them) go up again.
    const freshNames = fresh.flatMap((f) => [f.rec.audio_name, ...(f.rec.tags_name ? [f.rec.tags_name] : [])]);
    const freshHeld = await client.exists([...new Set(freshNames)]);
    for (const f of fresh) {
      if (freshHeld.has(f.rec.audio_name) && (!f.rec.tags_name || freshHeld.has(f.rec.tags_name))) {
        record(f.file, { ...f.rec, whole: f.rec.whole === 1, size: f.size, mtime_ms: f.mtimeMs });
        result.filesSkipped++;
      } else {
        work.push({ file: f.file, size: f.size, mtimeMs: f.mtimeMs });
      }
    }
    db.prepare(`UPDATE backup_run SET files_total = ?, bytes_total = ? WHERE id = ?`)
      .run(result.filesSkipped + work.length, work.reduce((n, w) => n + w.size, 0), runId);
    progress.run(result.filesSkipped, 0, runId);

    const uploads = new Map((db.prepare(`SELECT name, upload_id, salt, size, source FROM cloud_upload`).all() as UploadRow[]).map((r) => [r.name, r]));
    const recordUpload = db.prepare(`INSERT OR REPLACE INTO cloud_upload (name, upload_id, salt, size, source, started_at) VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
    const forgetUpload = db.prepare(`DELETE FROM cloud_upload WHERE name = ?`);
    /** Recorded part uploads that failed this run: kept for the next run. Every other record left at the end is aborted. */
    const keepUploads = new Set<string>();
    /** One upload per name per run: two files sharing a recording wait on the same one. */
    const inFlight = new Map<string, Promise<'uploaded' | 'held' | 'skipped'>>();

    /** Upload `length` bytes of `path` from `start` as `name`, resuming a recorded part upload when it's safe. */
    async function uploadSpan(p: Planned, name: string, start: number, length: number, expectSha: string): Promise<'uploaded' | 'held' | 'skipped'> {
      const size = encryptedSize(length);
      const changed = async () => {
        const st = await statOf(p.file.path);
        return !st || st.size !== p.size || st.mtimeMs !== p.mtimeMs;
      };
      if (await changed()) return 'skipped';
      let salt = newSalt();
      let resumeUploadId: string | undefined;
      const rec = uploads.get(name);
      if (rec) {
        // Reuse the recorded salt only over the same bytes: the current layout must put them where
        // the record says, and they must hash to what the name was made from.
        let same = false;
        try {
          const src = JSON.parse(rec.source) as { path: string; start: number; length: number };
          const now = await layoutOf(p.file.path);
          const nowStart = now.kind === 'split' ? now.audioStart : 0;
          const nowLength = now.kind === 'split' ? now.audioLength : now.size;
          same = rec.size === size && src.path === p.file.path && src.start === nowStart && src.length === nowLength
            && nowStart === start && nowLength === length && (await hashSpan(p.file.path, nowStart, nowLength)) === expectSha;
        } catch { same = false; }
        if (same) {
          salt = new Uint8Array(rec.salt);
          resumeUploadId = rec.upload_id;
        } else {
          await client.abortUpload(name, rec.upload_id);
          forgetUpload.run(name);
        }
        uploads.delete(name);
      }
      try {
        const r = await client.upload(name, size, fileEncrypter(keys, name, salt, p.file.path, start, length), {
          resumeUploadId,
          onUploadId: (id) => {
            if (id !== resumeUploadId) recordUpload.run(name, id, salt, size, JSON.stringify({ path: p.file.path, start, length }));
          },
          beforeComplete: async () => !(await changed()),
          shouldStop,
        });
        forgetUpload.run(name);
        result.bytesUploaded += r.bytes;
        return r.result;
      } catch (e) {
        keepUploads.add(name);
        throw e;
      }
    }

    /** The upload's result, and whether this caller started it (only that one counts it as uploaded). */
    async function once(name: string, f: () => Promise<'uploaded' | 'held' | 'skipped'>): Promise<{ result: 'uploaded' | 'held' | 'skipped'; mine: boolean }> {
      const shared = inFlight.get(name);
      if (shared) {
        const r = await shared;
        return { result: r === 'uploaded' ? 'held' : r, mine: false };
      }
      const pr = f();
      inFlight.set(name, pr);
      // A failed or skipped upload can be tried again by another file sharing it.
      pr.then((r) => { if (r === 'skipped') inFlight.delete(name); }, () => inFlight.delete(name));
      return { result: await pr, mine: true };
    }

    async function plan(w: { file: LibraryFile; size: number; mtimeMs: number }): Promise<Planned | 'changed'> {
      const layout = await layoutOf(w.file.path);
      if (layout.size !== w.size) return 'changed';
      const h = await hashLayout(w.file.path, layout);
      let tagsName: string | null = null;
      if (layout.kind === 'split') tagsName = objectName(keys, 't', sha256(await tagObject(w.file.path, layout, h.audioSha256!)));
      const st = await statOf(w.file.path);
      if (!st || st.size !== w.size || st.mtimeMs !== w.mtimeMs) return 'changed';
      await deps.afterHash?.(w.file.path);
      const whole = layout.kind === 'whole';
      return {
        ...w, layout, tagsName, fileSha256: h.fileSha256,
        audioSha256: whole ? h.fileSha256 : h.audioSha256!,
        audioName: objectName(keys, whole ? 'w' : 'a', whole ? h.fileSha256 : h.audioSha256!),
      };
    }

    for (let i = 0; i < work.length && !shouldStop(); i += BATCH) {
      const planned: Planned[] = [];
      for (const w of work.slice(i, i + BATCH)) {
        if (shouldStop()) break;
        try {
          const p = await plan(w);
          if (p === 'changed') { result.changedWhileReading++; tick(w.size); } else planned.push(p);
        } catch (e) {
          result.failed.push({ path: w.file.path, error: message(e) });
          tick(w.size);
        }
      }
      const held = await client.exists([...new Set(planned.flatMap((p) => [p.audioName, ...(p.tagsName ? [p.tagsName] : [])]))]);
      let fatalError: unknown = null;
      await pool(planned, deps.concurrency ?? 3, () => shouldStop() || fatalError !== null, async (p) => {
        try {
          let uploaded = false;
          let skipped = false;
          if (!held.has(p.audioName)) {
            const start = p.layout.kind === 'split' ? p.layout.audioStart : 0;
            const length = p.layout.kind === 'split' ? p.layout.audioLength : p.size;
            const { result: r } = await once(p.audioName, () => uploadSpan(p, p.audioName, start, length, p.audioSha256));
            if (r === 'uploaded') { result.audioUploaded++; uploaded = true; }
            if (r === 'skipped') skipped = true;
          }
          if (!skipped && p.tagsName && !held.has(p.tagsName) && p.layout.kind === 'split') {
            const layout = p.layout;
            const tagsName = p.tagsName;
            const { result: r } = await once(tagsName, async () => {
              const st = await statOf(p.file.path);
              if (!st || st.size !== p.size || st.mtimeMs !== p.mtimeMs) return 'skipped';
              const bytes = await tagObject(p.file.path, layout, p.audioSha256);
              if (objectName(keys, 't', sha256(bytes)) !== tagsName) return 'skipped';
              const u = await client.upload(tagsName, encryptedSize(bytes.length), bytesEncrypter(keys, tagsName, bytes), { shouldStop });
              result.bytesUploaded += u.bytes;
              return u.result;
            });
            if (r === 'uploaded') { result.tagsUploaded++; uploaded = true; }
            if (r === 'skipped') skipped = true;
          }
          const st = await statOf(p.file.path);
          if (skipped || !st || st.size !== p.size || st.mtimeMs !== p.mtimeMs) {
            result.changedWhileReading++;
          } else {
            record(p.file, {
              audio_name: p.audioName, tags_name: p.tagsName, whole: p.layout.kind === 'whole', audio_sha256: p.audioSha256,
              file_sha256: p.fileSha256, size: p.size, mtime_ms: p.mtimeMs,
            });
            if (uploaded) { result.filesCopied++; result.bytesCopied += p.size; } else result.filesSkipped++;
          }
        } catch (e) {
          if (e instanceof CloudBackupError && e.code === 'stopped') { stopped = true; return; }
          if (fatal(e)) { fatalError = e; return; }
          result.failed.push({ path: p.file.path, error: message(e) });
        }
        tick(p.size);
      });
      if (fatalError) throw fatalError;
    }
    if (shouldStop()) return finish('stopped');

    // Part uploads recorded earlier that this run neither finished nor needs to resume.
    for (const [name, rec] of uploads) {
      if (keepUploads.has(name)) continue;
      try {
        await client.abortUpload(name, rec.upload_id);
        forgetUpload.run(name);
      } catch { /* tried again next run */ }
    }

    // --- 2. Booth-made files ---------------------------------------------------------------------
    const extraStmt = db.prepare(`SELECT name, size, mtime_ms FROM cloud_extra WHERE root = ? AND rel_path = ?`);
    const recordExtra = db.prepare(
      `INSERT INTO cloud_extra (root, rel_path, name, size, mtime_ms) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (root, rel_path) DO UPDATE SET name = excluded.name, size = excluded.size, mtime_ms = excluded.mtime_ms`,
    );
    for (const root of ['artwork', 'analysis'] as const) {
      const dir = deps.extraRoots[root];
      const rels = await walk(dir);
      if (rels === null) continue;
      const seen = new Set(rels);
      for (const r of db.prepare(`SELECT rel_path FROM cloud_extra WHERE root = ?`).all(root) as { rel_path: string }[]) {
        if (!seen.has(r.rel_path)) db.prepare(`DELETE FROM cloud_extra WHERE root = ? AND rel_path = ?`).run(root, r.rel_path);
      }
      type Extra = { rel: string; size: number; mtimeMs: number; name: string; bytes: Uint8Array | null };
      const extras: Extra[] = [];
      for (const rel of rels) {
        if (shouldStop()) return finish('stopped');
        const path = join(dir, rel);
        const st = await statOf(path);
        if (!st) continue;
        const rec = extraStmt.get(root, rel) as { name: string; size: number; mtime_ms: number } | null;
        if (rec && rec.size === st.size && rec.mtime_ms === st.mtimeMs) { extras.push({ rel, ...st, name: rec.name, bytes: null }); continue; }
        try {
          const bytes = new Uint8Array(await readFile(path));
          extras.push({ rel, ...st, name: objectName(keys, 'f', sha256(bytes)), bytes });
        } catch (e) {
          result.failed.push({ path, error: message(e) });
        }
      }
      const heldExtras = await client.exists([...new Set(extras.map((x) => x.name))]);
      const doneNames = new Set<string>();
      for (const x of extras) {
        if (shouldStop()) return finish('stopped');
        const path = join(dir, x.rel);
        try {
          if (!heldExtras.has(x.name) && !doneNames.has(x.name)) {
            const bytes = x.bytes ?? new Uint8Array(await readFile(path));
            if (objectName(keys, 'f', sha256(bytes)) !== x.name) continue; // changed since it was read; next run
            const u = await client.upload(x.name, encryptedSize(bytes.length), bytesEncrypter(keys, x.name, bytes), { shouldStop });
            result.bytesUploaded += u.bytes;
            if (u.result === 'uploaded') result.extrasUploaded++;
          }
          doneNames.add(x.name);
          recordExtra.run(root, x.rel, x.name, x.size, x.mtimeMs);
        } catch (e) {
          if (e instanceof CloudBackupError && e.code === 'stopped') return finish('stopped');
          if (fatal(e)) throw e;
          result.failed.push({ path, error: message(e) });
        }
      }
    }

    // --- 3. where things were, the logs, then the snapshot ----------------------------------------------
    const places = placesNow(db, deps.places);
    db.transaction(() => {
      db.prepare(`DELETE FROM backup_place`).run();
      const ins = db.prepare(`INSERT OR REPLACE INTO backup_place (name, path) VALUES (?, ?)`);
      for (const p of places) ins.run(p.name, p.path);
    })();

    const id = ulid();
    try {
      for (const [which, path] of [['a', deps.logs.annotations], ['p', deps.logs.playlists]] as const) {
        let plain: Uint8Array;
        try { plain = new Uint8Array(await readFile(path)); } catch { plain = new Uint8Array(0); }
        await uploadBytes(client, keys, logName(id, which), Bun.gzipSync(plain as Uint8Array<ArrayBuffer>), result);
      }
      await uploadBytes(client, keys, snapshotName(id), await snapshotBytes(deps), result);
    } catch (e) {
      if (fatal(e)) throw e;
      return finish('failed', `Couldn’t back up the database: ${message(e)}`);
    }

    // --- 4. what's in use ---------------------------------------------------------------------------------
    const used = db.prepare(
      `SELECT audio_name AS name FROM cloud_file UNION SELECT tags_name FROM cloud_file WHERE tags_name IS NOT NULL UNION SELECT name FROM cloud_extra`,
    ).all() as { name: string }[];
    const u = await client.usedList(used.map((r) => r.name));
    result.nowUnused = u.nowUnused;
    result.backInUse = u.backInUse;
    return finish('done');
  } catch (e) {
    if (e instanceof CloudBackupError && e.code === 'stopped') return finish('stopped');
    return finish('failed', message(e));
  }
}

/** The places with a fixed path, and those found by pattern resolved from a library file that's in one. */
function placesNow(db: Database, places: Place[]): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  const files = places.some((p) => 'match' in p) ? libraryFiles(db) : [];
  for (const p of places) {
    if ('path' in p) { out.push({ name: p.name, path: p.path }); continue; }
    for (const f of files) {
      const m = p.match.exec(f.path);
      if (m?.[1]) { out.push({ name: p.name, path: m[1] }); break; }
    }
  }
  return out;
}

async function uploadBytes(client: CloudBackupClient, keys: LibraryKeys, name: string, plain: Uint8Array, result: CloudBackupResult): Promise<void> {
  let uploadId: string | null = null;
  try {
    const r = await client.upload(name, encryptedSize(plain.length), bytesEncrypter(keys, name, plain), { onUploadId: (id) => { uploadId = id; } });
    result.bytesUploaded += r.bytes;
  } catch (e) {
    // Nothing to resume from memory next time: don't leave the part upload open.
    if (uploadId) await client.abortUpload(name, uploadId).catch(() => {});
    throw e;
  }
}

/** The database as it is now, without what never leaves the Mac, checked and gzipped. */
async function snapshotBytes(deps: CloudBackupDeps): Promise<Uint8Array> {
  const tmp = join(tmpdir(), `booth-cloud-backup-${ulid()}.db`);
  try {
    deps.snapshotDb(tmp);
    stripLocalOnly(tmp);
    const check = new SqliteDatabase(tmp, { readonly: true });
    try {
      const ok = (check.prepare(`PRAGMA integrity_check`).get() as Record<string, string>)?.integrity_check;
      if (ok !== 'ok') throw new Error(`integrity check: ${ok}`);
    } finally {
      check.close();
    }
    return Bun.gzipSync(new Uint8Array(await readFile(tmp)));
  } finally {
    await rm(tmp, { force: true });
  }
}
