import { HEADER_SIZE, OBJECT_NAME, PART_PIECES, PIECE_SIZE, TAG_SIZE } from '../src/lib/cloudBackupProtocol';
import type { ObjectStorage } from './storage';
import type { Device, Store } from './store';

/**
 * Cloud backup's routes, under /api/cloud/v1. The cloud never touches audio:
 * it hands the Mac links to the bucket that last 15 minutes, and keeps a record
 * per stored object (scrambled name, size, when uploaded, since when unused).
 *
 * Only a complete makes a record, and only when the object that landed is the
 * size the Mac declared. Snapshots keep the newest 10 (with their logs); other
 * objects are kept while the Mac's used-list names them, and deleted by the
 * daily housekeeping 90 days after it stops. Download links are charged
 * against a 30-day allowance before they're signed (see DOWNLOAD_MULTIPLE).
 *
 * Desktop only. The detached guard (a recovered Mac reads only) sits in the
 * server, before these. Never log a link: it carries a signature.
 */

export const LINK_TTL_SEC = 15 * 60;
/** Encrypted objects up to this size go up in one PUT; larger ones in parts. */
export const SINGLE_PUT_MAX = 16 * 1024 * 1024;
/** Encrypted bytes in every part but the last; part 1 also carries the header. */
export const PART_SIZE = PART_PIECES * (PIECE_SIZE + TAG_SIZE);
export const KEEP_SNAPSHOTS = 10;
/**
 * The download allowance: in any 30 days a cloud may sign download links for at most 2.5× the
 * bytes it holds, or 5 GiB if that's more. B2 downloads are free up to 3× what an account stores
 * each month, so restoring over and over can't run up a bill even if every cloud spends all of it,
 * while a full restore, a "check everything" and a month of weekly samples still fit. A signed link
 * can be fetched more than once in its 15 minutes; B2's account caps bound that.
 */
export const DOWNLOAD_WINDOW_DAYS = 30;
export const DOWNLOAD_MULTIPLE = 2.5;
export const DOWNLOAD_FLOOR = 5 * 1024 ** 3;
export const UNUSED_DAYS = 90;
const MAX_NAMES = 1000;
const MAX_USED_NAMES = 5000;
const MAX_PART_LINKS = 32;
const MAX_PARTS = 10_000;
const MAX_SIZE = HEADER_SIZE + MAX_PARTS * PART_SIZE;

type Json = Record<string, unknown>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const bad = (error: string) => json(400, { error });

function isNames(v: unknown, max: number): v is string[] {
  return Array.isArray(v) && v.length <= max && v.every((n) => typeof n === 'string' && OBJECT_NAME.test(n));
}
const isName = (v: unknown): v is string => typeof v === 'string' && OBJECT_NAME.test(v);
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= MAX_SIZE;
/** How many parts an object of `size` encrypted bytes uploads in. */
const partsFor = (size: number) => Math.max(1, Math.ceil((size - HEADER_SIZE) / PART_SIZE));

/** Snapshot ULID from `db/<ULID>`; its logs are `log/<ULID>-a` and `-p`. */
const logsOf = (snapshot: string, names: string[]) => names.filter((n) => n.startsWith(`log/${snapshot.slice(3)}-`));

const DAY_MS = 86_400_000;

/** Whether the daily job is due: never run, or last run a day or more before `now`. */
export function housekeepingDue(last: string | null, now: Date): boolean {
  return last === null || now.getTime() - Date.parse(last) >= DAY_MS;
}
/** Part uploads left open this long are abandoned. */
const ABANDONED_MS = DAY_MS;

/**
 * The daily job: delete objects unused for 90 days, abort part uploads and drop used-lists
 * abandoned for a day, and forget the key check once backup has been off 90 days and nothing
 * is left. A failed delete keeps its record, so the next run tries again.
 */
export async function housekeeping(deps: { store: Store; storage: ObjectStorage; now: Date }): Promise<{ deleted: number; aborted: number; listsDropped: number }> {
  const { store, storage, now } = deps;
  const warn = (what: string, e: unknown) => console.warn(`[cloud] backup housekeeping could not ${what}: ${e instanceof Error ? e.message : String(e)}`);
  const unusedCutoff = new Date(now.getTime() - UNUSED_DAYS * DAY_MS);
  const abandonedCutoff = new Date(now.getTime() - ABANDONED_MS);

  let deleted = 0;
  for (const name of store.objectsUnusedBefore(unusedCutoff)) {
    try {
      await storage.delete(name);
      store.dropObject(name);
      deleted++;
    } catch (e) { warn('delete an object', e); }
  }

  let aborted = 0;
  for (const id of store.uploadsStartedBefore(abandonedCutoff)) {
    const up = store.upload(id);
    if (!up) continue;
    try {
      await storage.abortMultipart(up.name, id);
      store.endUpload(id);
      aborted++;
    } catch (e) { warn('abort an upload', e); }
  }
  // Uploads the bucket holds that no record knows (a crash between creating one and recording it).
  try {
    for (const u of await storage.listMultipartUploads()) {
      if (u.initiated >= abandonedCutoff || store.upload(u.uploadId)) continue;
      try {
        await storage.abortMultipart(u.key, u.uploadId);
        aborted++;
      } catch (e) { warn('abort an upload', e); }
    }
  } catch (e) { warn('list uploads', e); }

  const listsDropped = store.dropUsedListsBefore(abandonedCutoff);

  store.setLastHousekeeping(now);
  const st = store.backupState();
  if (!st.on && st.keyCheck && st.offSince && Date.parse(st.offSince) <= unusedCutoff.getTime() && store.allObjects().length === 0) {
    store.clearKeyCheck();
  }
  return { deleted, aborted, listsDropped };
}

export function backupRoutes(deps: {
  store: Store;
  storage: ObjectStorage | null;
  now: () => Date;
  /** Devices signed out by "this is my Mac now", so the server can end their event streams. */
  onSignedOut?: (deviceIds: string[]) => void;
  /** A small JSON body, or null when it isn't JSON or is too large. */
  readJson?: (req: Request) => Promise<unknown>;
}): (req: Request, path: string, device: Device) => Promise<Response | null> {
  const { store, storage, now } = deps;
  const readBody = deps.readJson ?? (async (req: Request) => { try { return await req.json(); } catch { return null; } });
  const expiresAt = () => new Date(now().getTime() + LINK_TTL_SEC * 1000).toISOString();

  /** Drop snapshots past the newest 10, with their logs, from storage and the records. */
  async function retain(s: ObjectStorage): Promise<void> {
    const old = store.snapshotsBeyond(KEEP_SNAPSHOTS);
    if (!old.length) return;
    const logs = store.objectRecords('log/').map((r) => r.name);
    for (const snap of old) {
      for (const n of [...logsOf(snap, logs), snap]) {
        try {
          await s.delete(n);
          store.dropObject(n);
        } catch (e) {
          // Kept on record: the next complete tries again.
          console.warn(`[cloud] backup retention could not delete an object: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }

  async function backup(req: Request, path: string, method: string, s: ObjectStorage): Promise<Response> {
    if (path === '/backup/snapshots' && method === 'GET') {
      const logs = store.objectRecords('log/').map((r) => r.name);
      return json(200, { snapshots: store.objectRecords('db/').map((r) => ({ ...r, logs: logsOf(r.name, logs) })) });
    }
    if (path === '/backup/state' && method === 'GET') return json(200, store.backupState());
    if (method !== 'POST') return json(404, { error: 'not found' });
    const b = (await readBody(req)) as Json | null;
    if (!b || typeof b !== 'object') return bad('a JSON body is required');

    switch (path) {
      case '/backup/exists': {
        if (!isNames(b.names, MAX_NAMES)) return bad('names: up to 1,000 object names');
        return json(200, { held: store.heldObjects(b.names) });
      }
      case '/backup/upload': {
        if (!isName(b.name) || !isSize(b.size)) return bad('name and size required');
        if (store.heldObjects([b.name]).length) return json(200, { held: true });
        if (b.size <= SINGLE_PUT_MAX) return json(200, { url: await s.presignPut(b.name, LINK_TTL_SEC), expiresAt: expiresAt() });
        const uploadId = await s.createMultipart(b.name);
        store.startUpload(uploadId, b.name, b.size, now());
        return json(200, { uploadId, partSize: PART_SIZE });
      }
      case '/backup/upload/parts': {
        if (!isName(b.name) || typeof b.uploadId !== 'string') return bad('name and uploadId required');
        const up = store.upload(b.uploadId);
        if (!up || up.name !== b.name) return json(404, { error: 'unknown_upload' });
        store.touchUpload(b.uploadId, now());
        const last = partsFor(up.size);
        const parts = b.parts;
        if (!Array.isArray(parts) || !parts.length || parts.length > MAX_PART_LINKS ||
          !parts.every((p) => Number.isInteger(p) && p >= 1 && p <= last)) return bad(`parts: up to ${MAX_PART_LINKS} part numbers from 1 to ${last}`);
        const urls: Record<string, string> = {};
        for (const p of parts as number[]) urls[p] = await s.presignPart(up.name, b.uploadId, p, LINK_TTL_SEC);
        return json(200, { urls, expiresAt: expiresAt() });
      }
      case '/backup/upload/status': {
        if (!isName(b.name) || typeof b.uploadId !== 'string') return bad('name and uploadId required');
        const up = store.upload(b.uploadId);
        if (!up || up.name !== b.name) return json(404, { error: 'unknown_upload' });
        store.touchUpload(b.uploadId, now());
        return json(200, { parts: await s.listParts(up.name, b.uploadId) });
      }
      case '/backup/upload/complete': return complete(b, s);
      case '/backup/upload/abort': {
        // The Mac gives up on a part upload (the file changed, or a resume must start over).
        if (!isName(b.name) || typeof b.uploadId !== 'string') return bad('name and uploadId required');
        const up = store.upload(b.uploadId);
        if (!up || up.name !== b.name) return json(200, { ok: true });
        await s.abortMultipart(up.name, b.uploadId);
        store.endUpload(b.uploadId);
        return json(200, { ok: true });
      }
      case '/backup/download': {
        if (!isNames(b.names, MAX_NAMES)) return bad('names: up to 1,000 object names');
        const held = store.heldSizes(b.names);
        const bytes = held.reduce((n, o) => n + o.size, 0);
        if (bytes > 0) {
          const charged = store.chargeDownload(bytes, now(), { windowDays: DOWNLOAD_WINDOW_DAYS, multiple: DOWNLOAD_MULTIPLE, floor: DOWNLOAD_FLOOR });
          if (!charged.ok) return json(429, { error: 'download_allowance', until: charged.until });
        }
        const urls: Record<string, string> = {};
        for (const o of held) urls[o.name] = await s.presignGet(o.name, LINK_TTL_SEC);
        return json(200, { urls, expiresAt: expiresAt() });
      }
      case '/backup/used/start': return json(200, { listId: store.startUsedList(now()) });
      case '/backup/used/add': {
        if (typeof b.listId !== 'string' || !isNames(b.names, MAX_USED_NAMES)) return bad('listId and up to 5,000 names required');
        return store.addUsed(b.listId, b.names) ? json(200, { ok: true }) : json(404, { error: 'unknown_list' });
      }
      case '/backup/used/finish': {
        if (typeof b.listId !== 'string') return bad('listId required');
        const r = store.finishUsedList(b.listId, now());
        return r ? json(200, r) : json(404, { error: 'unknown_list' });
      }
      case '/backup/audit': {
        const records = store.allObjects();
        const held = new Map<string, number>();
        for await (const o of s.list()) held.set(o.key, o.size);
        // An empty bucket with records is far likelier a wrong bucket or key than everything lost.
        if (held.size === 0 && records.length > 0) return json(503, { error: 'storage_empty' });
        let missing = 0;
        for (const r of records) {
          if (held.get(r.name) === r.size) continue;
          // Confirm before dropping: a listing can miss a key, or a complete can land meanwhile.
          if ((await s.head(r.name)) === r.size || store.objectSize(r.name) !== r.size) continue;
          store.dropObject(r.name);
          missing++;
        }
        return json(200, { checked: records.length, missing });
      }
      case '/backup/on': {
        if (typeof b.keyCheck !== 'string' || !/^[0-9a-f]{32}$/.test(b.keyCheck)) return bad('keyCheck: 32 hex characters');
        const st = store.backupState();
        if (st.keyCheck && st.keyCheck !== b.keyCheck && store.allObjects().length) return json(409, { error: 'other_key' });
        store.setBackupOn(b.keyCheck);
        return json(200, { ok: true });
      }
      case '/backup/off': {
        store.setBackupOff(now());
        return json(200, { ok: true });
      }
    }
    return json(404, { error: 'not found' });
  }

  async function complete(b: Json, s: ObjectStorage): Promise<Response> {
    if (!isName(b.name) || !isSize(b.size)) return bad('name and size required');
    const name = b.name;
    const size = b.size;
    const uploadId = typeof b.uploadId === 'string' ? b.uploadId : null;
    const up = uploadId ? store.upload(uploadId) : null;
    if (up && up.name !== name) return json(404, { error: 'unknown_upload' });
    const recorded = store.objectSize(name);
    if (recorded !== null) {
      // A retry of a complete that already succeeded; a different size never touches the held object.
      if (recorded !== size) return json(409, { error: 'size_mismatch' });
      if (up) {
        await s.abortMultipart(name, uploadId!).catch(() => {});
        store.endUpload(uploadId!);
      }
      return json(200, { ok: true });
    }
    // B2's complete can succeed with the answer lost (a timeout, a restart): a retry then finds
    // no upload to complete, so what landed decides, not the error.
    let completeFailed: unknown = null;
    if (up) {
      if (up.size !== size) return bad('size differs from the upload');
      let parts: { part: number; etag: string }[];
      if (b.parts !== undefined) {
        if (!Array.isArray(b.parts) || !b.parts.length || b.parts.length > MAX_PARTS ||
          !b.parts.every((p) => Number.isInteger(p?.part) && typeof p?.etag === 'string')) return bad('parts: { part, etag } list');
        parts = (b.parts as { part: number; etag: string }[]).map((p) => ({ part: p.part, etag: p.etag }));
      } else {
        parts = (await s.listParts(name, uploadId!)).map((p) => ({ part: p.part, etag: p.etag }));
      }
      try { await s.completeMultipart(name, uploadId!, parts); } catch (e) { completeFailed = e; }
    }
    const landed = await s.head(name);
    if (uploadId && !up && landed !== size) return json(404, { error: 'unknown_upload' });
    if (completeFailed && landed !== size) throw completeFailed;
    if (landed === null) return json(409, { error: 'missing' });
    if (landed !== size) {
      await s.delete(name);
      return json(409, { error: 'size_mismatch' });
    }
    store.recordObject(name, size, now());
    // Only once the object is on record: a retry until then can still find the upload.
    if (up) store.endUpload(uploadId!);
    if (name.startsWith('db/')) await retain(s);
    return json(200, { ok: true });
  }

  async function recovery(req: Request, path: string, method: string, device: Device): Promise<Response> {
    if (path === '/recovery' && method === 'GET') return json(200, store.recoveryLeft());
    if (path === '/recovery' && method === 'PUT') {
      const b = (await readBody(req)) as Json | null;
      const codes = b?.codes;
      if (!Array.isArray(codes) || codes.length !== 8 || !codes.every((c) =>
        typeof c?.proof === 'string' && /^[0-9a-f]{64}$/.test(c.proof) &&
        typeof c?.keyCopy === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(c.keyCopy)) ||
        new Set(codes.map((c) => c.proof)).size !== 8) {
        return bad('codes: eight { proof: 64 hex, keyCopy: base64url }');
      }
      store.replaceRecoveryCodes(codes.map((c) => ({ proof: c.proof, keyCopy: c.keyCopy })));
      return json(200, { ok: true });
    }
    if (path === '/this-mac' && method === 'POST') {
      if (!store.isDetached(device.id)) return json(409, { error: 'not_detached' });
      const out = store.claimDesktop(device.id, now());
      deps.onSignedOut?.(out);
      return json(200, { ok: true, signedOut: out.length });
    }
    return json(404, { error: 'not found' });
  }

  return async (req, path, device) => {
    const isBackup = path.startsWith('/backup/');
    if (!isBackup && path !== '/recovery' && path !== '/this-mac') return null;
    if (device.kind !== 'desktop') return json(403, { error: 'desktop_only' });
    if (!isBackup) return recovery(req, path, req.method, device);
    if (!storage) return json(503, { error: 'no_storage' });
    return backup(req, path, req.method, storage);
  };
}
