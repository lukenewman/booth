import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { applyEdit } from '../src/lib/server/edits/apply';
import type { ApplyDeps, ApplyResult, ApplyStatus } from '../src/lib/server/edits/result';
import type { EditBody } from '../src/lib/server/edits/types';
import { validateEditBody } from '../src/lib/server/edits/validate';
import type { Device, Store } from './store';

/**
 * The cloud's copy of the library: the latest snapshot from the Mac, with the
 * edits that arrived since applied on top. It is never "local": every edit,
 * the Mac's included, goes through newest-wins, so the cloud and the Mac reach
 * the same answer whatever order edits arrive in.
 */

export const cloudDeps: ApplyDeps = {
  localOrigin: 'cloud',
  journal: { annotation: () => {}, styleColor: () => {}, playlist: () => {} },
  ownedWrites: { tracks: () => {}, release: () => {} },
  requestDiscogsSync: () => {},
};

export function expectedMigration(migrationsDir: string): string {
  const last = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort().at(-1);
  if (!last) throw new Error(`no migrations in ${migrationsDir}`);
  return last;
}

type IncomingStatus = ApplyStatus | 'invalid' | 'logged' | 'failed';
const MAX_SNAPSHOT_BYTES = 2 * 1024 ** 3;
const DAY_MS = 86_400_000;
interface SnapshotInfo { at: string; migration: string; editsThrough: number }

function readInfo(path: string): SnapshotInfo | null {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as SnapshotInfo | null;
    return v && typeof v.migration === 'string' && Number.isInteger(v.editsThrough) ? v : null;
  } catch {
    return null;
  }
}

function openLive(path: string): Database {
  const d = new Database(path);
  d.exec('PRAGMA foreign_keys = ON');
  d.exec('PRAGMA trusted_schema = OFF');
  return d;
}

export function openLibrary(opts: { dir: string; migrationsDir: string; store: Store }) {
  const libPath = join(opts.dir, 'library.db');
  const infoPath = join(opts.dir, 'library.json');
  const expected = expectedMigration(opts.migrationsDir);
  // Leftovers from a swap cut short (a crash, a full disk): never in use once we're starting.
  for (const f of readdirSync(opts.dir)) {
    if (f.startsWith('library.incoming-') || f.startsWith('library.json.incoming-')) rmSync(join(opts.dir, f), { force: true });
  }
  // A library file without a readable marker file is not a usable copy: wait for the next snapshot.
  let info = existsSync(libPath) ? readInfo(infoPath) : null;
  let db: Database | null = info ? openLive(libPath) : null;

  /** Apply every logged edit after `after` to `target`, in batches; returns how many. */
  function applyLogged(target: Database, after: number): number {
    let n = 0;
    for (;;) {
      const batch = opts.store.editsAfter(after, 500);
      if (!batch.length) return n;
      for (const e of batch) {
        // An edit that throws is skipped (its transaction rolled back); it must not freeze the cloud.
        try {
          applyEdit(target, { at: e.at, origin: e.origin, body: e.body, id: String(e.id) }, cloudDeps);
        } catch { /* isolated */ }
        after = e.id;
        n++;
      }
    }
  }

  return {
    db: () => db,
    snapshotInfo: () => info,
    /** The database version this cloud's code runs: what snapshots must match, and which edit kinds it knows. */
    migration: expected,

    acceptSnapshot(gz: Uint8Array, migration: string, editsThrough: number, now = new Date()):
      { ok: true; reapplied: number } | { ok: false; status: 400 | 409; error: string; cloud?: string } {
      if (migration !== expected) return { ok: false, status: 409, error: 'version_mismatch', cloud: expected };
      if (!Number.isInteger(editsThrough) || editsThrough < 0 || editsThrough > opts.store.latestEditId()) {
        return { ok: false, status: 400, error: 'invalid edit marker' };
      }
      let bytes: Uint8Array;
      try {
        bytes = gunzipSync(gz, { maxOutputLength: MAX_SNAPSHOT_BYTES });
      } catch {
        return { ok: false, status: 400, error: 'snapshot is not valid gzip or is too large' };
      }
      // Build and check the new copy beside the old one; the old one is untouched until it is ready.
      const tmp = join(opts.dir, `library.incoming-${Date.now()}.db`);
      let incoming: Database | null = null;
      let reapplied = 0;
      try {
        writeFileSync(tmp, bytes);
        incoming = new Database(tmp);
        incoming.exec('PRAGMA foreign_keys = ON');
        incoming.exec('PRAGMA trusted_schema = OFF');
        const check = incoming.prepare('PRAGMA integrity_check').get() as { integrity_check: string } | null;
        if (check?.integrity_check !== 'ok') throw new Error('integrity check failed');
        const last = (incoming.prepare(`SELECT MAX(id) AS id FROM _migrations`).get() as { id: string | null }).id;
        if (last !== expected) {
          incoming.close();
          incoming = null;
          rmSync(tmp, { force: true });
          return { ok: false, status: 409, error: 'version_mismatch', cloud: expected };
        }
        // The upload is untrusted: nothing may run on its own when edits are applied.
        const code = incoming.prepare(`SELECT 1 FROM sqlite_master WHERE type IN ('trigger','view') LIMIT 1`).get();
        if (code) throw new Error('snapshot contains a trigger or view');
        reapplied = applyLogged(incoming, editsThrough);
        // No WAL sidecars may travel with the file into place.
        incoming.exec('PRAGMA journal_mode = DELETE');
        incoming.close();
        incoming = null;
        renameSync(tmp, libPath);
      } catch (e) {
        try { incoming?.close(); } catch { /* already unusable */ }
        rmSync(tmp, { force: true });
        return { ok: false, status: 400, error: `snapshot refused: ${e instanceof Error ? e.message : String(e)}` };
      }
      // The new file is in place; only now let go of the old handle.
      const old = db;
      db = openLive(libPath);
      old?.close();
      info = { at: now.toISOString(), migration, editsThrough };
      // Beside, then into place: a crash mid-write must not leave a marker that can't be read.
      const infoTmp = join(opts.dir, `library.json.incoming-${crypto.randomUUID()}`);
      writeFileSync(infoTmp, JSON.stringify(info));
      renameSync(infoTmp, infoPath);
      return { ok: true, reapplied };
    },

    /**
     * Edits the person just made through the cloud, at the desktop's own
     * paths: like the desktop's own edits they always apply, stamped just past
     * any newer change they override, and are logged with that stamp so the
     * Mac's replay judges them the same way. Only applied edits are logged.
     * Bodies must already be valid; there must be a library.
     */
    applyAsPerson(bodies: EditBody[], device: Device, now = new Date()):
      { id: number | null; status: ApplyStatus | 'failed' | 'logged'; reason?: string; code?: 400 | 409; data?: unknown; at?: string }[] {
      const deps: ApplyDeps = { ...cloudDeps, localOrigin: device.kind };
      return bodies.map((body) => {
        if (!db) return { id: null, status: 'logged' as const, reason: 'Waiting for your Mac to send the library.' };
        let r: ApplyResult;
        try {
          r = applyEdit(db, { at: now.toISOString(), origin: device.kind, body }, deps);
        } catch (err) {
          return { id: null, status: 'failed' as const, reason: err instanceof Error ? err.message : String(err) };
        }
        if (r.status !== 'applied') return { id: null, status: r.status, reason: r.reason, code: r.code, data: r.data };
        const at = r.at ?? now.toISOString();
        const id = opts.store.appendEdit({ at, origin: device.kind, body, deviceId: device.id }, now);
        return { id, status: r.status, data: r.data, at };
      });
    },

    applyIncoming(entries: { at: string; body: unknown }[], device: Device):
      { id: number | null; status: IncomingStatus; reason?: string; code?: 400 | 409; data?: unknown; at?: string }[] {
      return entries.map((e) => {
        const v = validateEditBody(e.body);
        if (!v.ok) return { id: null, status: 'invalid' as const, reason: v.error };
        const at = typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : null;
        if (!at) return { id: null, status: 'invalid' as const, reason: 'invalid time' };
        const ms = Date.parse(at);
        const year = new Date(ms).getUTCFullYear();
        if (ms > Date.now() + DAY_MS || year < 2000 || year > 9999) return { id: null, status: 'invalid' as const, reason: 'invalid time' };
        const id = opts.store.appendEdit({ at, origin: device.kind, body: v.body, deviceId: device.id });
        if (!db) return { id, status: 'logged' as const };
        try {
          const r = applyEdit(db, { at, origin: device.kind, body: v.body, id: String(id) }, cloudDeps);
          return { id, status: r.status, reason: r.reason, code: r.code, data: r.data, at: r.at };
        } catch (err) {
          return { id, status: 'failed' as const, reason: err instanceof Error ? err.message : String(err) };
        }
      });
    },

    close() {
      db?.close();
      db = null;
    },
  };
}

export type Library = ReturnType<typeof openLibrary>;
