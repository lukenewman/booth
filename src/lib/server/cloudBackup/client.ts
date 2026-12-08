/**
 * The Mac's side of Booth Cloud's backup routes.
 *
 * Bytes never pass through the cloud: it hands out short-lived links and the
 * Mac sends each object straight to storage with them. Objects up to 16 MiB
 * go up in one PUT; larger ones in parts of 32 pieces, each encrypted into
 * memory just before it's sent (a link needs a known length). A part upload
 * can be resumed: the cloud says which parts landed and only the rest are
 * sent. A link that expired (the laptop slept) is asked for again.
 *
 * Errors come back as a CloudBackupError whose code says what the caller
 * should do: `offline` (try later), `detached` (this Mac only reads until it's
 * confirmed as the Mac), `no_storage` and `storage_empty` (the cloud's
 * storage isn't there or looks wiped: stop, upload nothing), `refused` (the
 * cloud said no; `reason` has its error), `stopped` (asked to stop),
 * `allowance` (the cloud's monthly download allowance is spent: stop the run,
 * the message says when it frees up).
 */
import { HEADER_SIZE, PART_PIECES, PIECE_SIZE, TAG_SIZE } from '../../cloudBackupProtocol';

export class CloudBackupError extends Error {
  constructor(
    readonly code: 'offline' | 'detached' | 'no_storage' | 'storage_empty' | 'refused' | 'stopped' | 'allowance',
    message: string,
    /** The cloud's own error, when it gave one (e.g. `unknown_upload`, `other_key`). */
    readonly reason?: string,
  ) {
    super(message);
    this.name = 'CloudBackupError';
  }
}

/** Encrypted bytes for pieces `fromPiece` up to (not including) `toPiece`; the header comes first when `fromPiece` is 0. */
export type EncryptPart = (fromPiece: number, toPiece: number) => AsyncIterable<Uint8Array>;

export interface UploadOptions {
  /** A part upload recorded by an earlier run: only the parts it lacks are sent. */
  resumeUploadId?: string;
  /** Called once a new part upload exists, before any part is sent, so it can be recorded. */
  onUploadId?(id: string): void;
  /** Last check before completing; false aborts (parts) or leaves it uncompleted (single) and answers 'skipped'. */
  beforeComplete?(): Promise<boolean>;
  /** Checked before each part; true throws CloudBackupError 'stopped' and leaves the upload to resume. */
  shouldStop?(): boolean;
}

export interface CloudBackupClient {
  audit(): Promise<{ checked: number; missing: number }>;
  exists(names: string[]): Promise<Set<string>>;
  upload(name: string, size: number, encrypt: EncryptPart, opts?: UploadOptions): Promise<{ result: 'uploaded' | 'held' | 'skipped'; bytes: number }>;
  abortUpload(name: string, uploadId: string): Promise<void>;
  downloadUrls(names: string[]): Promise<Map<string, string>>;
  /** `range.end` is exclusive. */
  fetchObject(url: string, range?: { start: number; end: number }): Promise<ReadableStream<Uint8Array>>;
  usedList(names: string[]): Promise<{ nowUnused: number; backInUse: number }>;
  snapshots(): Promise<{ name: string; size: number; uploadedAt: string; logs: string[] }[]>;
  state(): Promise<{ on: boolean; keyCheck: string | null; offSince: string | null }>;
  turnOn(keyCheck: string): Promise<void>;
  turnOff(): Promise<void>;
  recoveryLeft(): Promise<{ left: number; withKey: number }>;
  replaceRecovery(codes: { proof: string; keyCopy: string }[]): Promise<void>;
  keyFromCode(proof: string): Promise<string>;
  claimThisMac(): Promise<void>;
}

const NAMES_PER_REQUEST = 1000;
const USED_PER_PAGE = 5000;
const LINKS_PER_REQUEST = 32;
const PART_SIZE = PART_PIECES * (PIECE_SIZE + TAG_SIZE);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Pieces in an object of `size` encrypted bytes (each piece adds its tag; only the last may be short). */
export function piecesIn(size: number): number {
  return Math.max(1, Math.ceil((size - HEADER_SIZE) / (PIECE_SIZE + TAG_SIZE)));
}

async function collect(it: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const p of it) parts.push(p);
  return new Uint8Array(Buffer.concat(parts));
}

function allowanceMessage(until: unknown): string {
  const d = typeof until === 'string' ? new Date(`${until}T00:00:00Z`) : null;
  const when = d && !Number.isNaN(d.getTime())
    ? ` Downloads can carry on from ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.`
    : '';
  return `Booth Cloud’s download allowance for the last 30 days is used up.${when}`;
}

/** A cloud answer as an error, or null when it's fine. */
function errorFor(status: number, body: { error?: string; until?: unknown } | null): CloudBackupError | null {
  if (status >= 200 && status < 300) return null;
  const reason = typeof body?.error === 'string' ? body.error : undefined;
  if (status === 429 && reason === 'download_allowance') return new CloudBackupError('allowance', allowanceMessage(body?.until), reason);
  if (status === 503 && reason === 'no_storage') return new CloudBackupError('no_storage', 'Booth Cloud has no storage set up for backups.', reason);
  if (status === 503 && reason === 'storage_empty') return new CloudBackupError('storage_empty', 'Booth Cloud’s storage looks empty; nothing was uploaded.', reason);
  if (status >= 500) return new CloudBackupError('offline', `Booth Cloud answered ${status}.`, reason);
  if (status === 409 && reason === 'detached') return new CloudBackupError('detached', 'This Mac reads the backup only until it’s confirmed as your Mac.', reason);
  return new CloudBackupError('refused', `Booth Cloud refused: ${reason ?? status}.`, reason);
}

export function createBackupClient(cfg: { url: string; token: string; fetch?: typeof fetch }): CloudBackupClient {
  const f = cfg.fetch ?? fetch;
  const base = `${cfg.url.replace(/\/+$/, '')}/api/cloud/v1`;

  async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await f(base + path, {
        method,
        headers: { authorization: `Bearer ${cfg.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new CloudBackupError('offline', `Booth Cloud can’t be reached: ${message(e)}`);
    }
    let data: unknown = null;
    try { data = await res.json(); } catch { data = null; }
    const err = errorFor(res.status, data as { error?: string } | null);
    if (err) throw err;
    return data as T;
  }
  const post = <T>(path: string, body: unknown = {}) => call<T>('POST', path, body);

  /** PUT bytes through a link; the ETag, or 'expired' when the link has run out. */
  async function put(url: string, bytes: Uint8Array): Promise<string | 'expired'> {
    let res: Response;
    try {
      res = await f(url, { method: 'PUT', body: bytes as Uint8Array<ArrayBuffer> });
    } catch (e) {
      throw new CloudBackupError('offline', `Storage can’t be reached: ${message(e)}`);
    }
    await res.arrayBuffer().catch(() => {});
    if (res.status === 403) return 'expired';
    if (!res.ok) throw new CloudBackupError('offline', `Storage answered ${res.status}.`);
    return res.headers.get('etag') ?? '';
  }

  /** Complete, once more if the answer was lost: a retried complete is safe. */
  async function complete(body: { name: string; size: number; uploadId?: string }): Promise<void> {
    try {
      await post('/backup/upload/complete', body);
    } catch (e) {
      if (!(e instanceof CloudBackupError) || e.code !== 'offline') throw e;
      await post('/backup/upload/complete', body);
    }
  }

  async function abortUpload(name: string, uploadId: string): Promise<void> {
    await post('/backup/upload/abort', { name, uploadId });
  }

  async function uploadSingle(name: string, size: number, url: string, encrypt: EncryptPart, opts: UploadOptions) {
    const bytes = await collect(encrypt(0, piecesIn(size)));
    if (bytes.length !== size) throw new Error(`encrypted ${bytes.length} bytes, expected ${size}`);
    if ((await put(url, bytes)) === 'expired') {
      const again = await post<{ url?: string; held?: boolean }>('/backup/upload', { name, size });
      if (again.held) return { result: 'held' as const, bytes: 0 };
      if (!again.url || (await put(again.url, bytes)) === 'expired') throw new CloudBackupError('offline', 'The upload link expired twice.');
    }
    if (opts.beforeComplete && !(await opts.beforeComplete())) return { result: 'skipped' as const, bytes: 0 };
    await complete({ name, size });
    return { result: 'uploaded' as const, bytes: size };
  }

  async function uploadParts(name: string, size: number, uploadId: string, landed: Map<number, number>, encrypt: EncryptPart, opts: UploadOptions) {
    const pieces = piecesIn(size);
    const partCount = Math.ceil(pieces / PART_PIECES);
    const range = (part: number) => ({ from: (part - 1) * PART_PIECES, to: Math.min(part * PART_PIECES, pieces) });
    const partSize = (part: number) => {
      if (part < partCount) return (part === 1 ? HEADER_SIZE : 0) + PART_SIZE;
      return size - HEADER_SIZE - (partCount - 1) * PART_SIZE + (part === 1 ? HEADER_SIZE : 0);
    };
    const needed: number[] = [];
    for (let p = 1; p <= partCount; p++) if (landed.get(p) !== partSize(p)) needed.push(p);
    let bytes = 0;
    for (const batch of chunks(needed, LINKS_PER_REQUEST)) {
      let urls = (await post<{ urls: Record<string, string> }>('/backup/upload/parts', { name, uploadId, parts: batch })).urls;
      for (const part of batch) {
        if (opts.shouldStop?.()) throw new CloudBackupError('stopped', 'Stopped.');
        const { from, to } = range(part);
        const body = await collect(encrypt(from, to));
        if (body.length !== partSize(part)) throw new Error(`part ${part} encrypted to ${body.length} bytes, expected ${partSize(part)}`);
        if ((await put(urls[part], body)) === 'expired') {
          // The links ran out (a slow connection, the laptop slept): ask for the rest of this batch again.
          urls = (await post<{ urls: Record<string, string> }>('/backup/upload/parts', { name, uploadId, parts: batch.slice(batch.indexOf(part)) })).urls;
          if ((await put(urls[part], body)) === 'expired') throw new CloudBackupError('offline', 'The upload link expired twice.');
        }
        bytes += body.length;
      }
    }
    if (opts.beforeComplete && !(await opts.beforeComplete())) {
      await abortUpload(name, uploadId);
      return { result: 'skipped' as const, bytes: 0 };
    }
    await complete({ name, size, uploadId });
    return { result: 'uploaded' as const, bytes };
  }

  return {
    async audit() {
      return post<{ checked: number; missing: number }>('/backup/audit');
    },
    async exists(names) {
      const held = new Set<string>();
      for (const batch of chunks(names, NAMES_PER_REQUEST)) {
        for (const n of (await post<{ held: string[] }>('/backup/exists', { names: batch })).held) held.add(n);
      }
      return held;
    },
    async upload(name, size, encrypt, opts = {}) {
      if (opts.resumeUploadId) {
        try {
          const st = await post<{ parts: { part: number; size: number }[] }>('/backup/upload/status', { name, uploadId: opts.resumeUploadId });
          return await uploadParts(name, size, opts.resumeUploadId, new Map(st.parts.map((p) => [p.part, p.size])), encrypt, opts);
        } catch (e) {
          // The cloud forgot it (completed, or abandoned and cleaned up): start a new one.
          if (!(e instanceof CloudBackupError) || e.reason !== 'unknown_upload') throw e;
        }
      }
      const r = await post<{ held?: boolean; url?: string; uploadId?: string }>('/backup/upload', { name, size });
      if (r.held) return { result: 'held', bytes: 0 };
      if (r.url) return uploadSingle(name, size, r.url, encrypt, opts);
      if (!r.uploadId) throw new CloudBackupError('refused', 'Booth Cloud gave neither a link nor an upload.');
      opts.onUploadId?.(r.uploadId);
      return uploadParts(name, size, r.uploadId, new Map(), encrypt, opts);
    },
    abortUpload,
    async downloadUrls(names) {
      const urls = new Map<string, string>();
      for (const batch of chunks(names, NAMES_PER_REQUEST)) {
        for (const [n, u] of Object.entries((await post<{ urls: Record<string, string> }>('/backup/download', { names: batch })).urls)) urls.set(n, u);
      }
      return urls;
    },
    async fetchObject(url, range) {
      let res: Response;
      try {
        res = await f(url, range ? { headers: { range: `bytes=${range.start}-${range.end - 1}` } } : undefined);
      } catch (e) {
        throw new CloudBackupError('offline', `Storage can’t be reached: ${message(e)}`);
      }
      if (!res.ok || !res.body) throw new CloudBackupError(res.status >= 500 ? 'offline' : 'refused', `Storage answered ${res.status}.`);
      return res.body;
    },
    async usedList(names) {
      const { listId } = await post<{ listId: string }>('/backup/used/start');
      for (const page of chunks(names, USED_PER_PAGE)) await post('/backup/used/add', { listId, names: page });
      return post<{ nowUnused: number; backInUse: number }>('/backup/used/finish', { listId });
    },
    async snapshots() {
      return (await call<{ snapshots: { name: string; size: number; uploadedAt: string; logs: string[] }[] }>('GET', '/backup/snapshots')).snapshots;
    },
    async state() {
      return call<{ on: boolean; keyCheck: string | null; offSince: string | null }>('GET', '/backup/state');
    },
    async turnOn(keyCheck) {
      await post('/backup/on', { keyCheck });
    },
    async turnOff() {
      await post('/backup/off');
    },
    async recoveryLeft() {
      return call<{ left: number; withKey: number }>('GET', '/recovery');
    },
    async replaceRecovery(codes) {
      await call('PUT', '/recovery', { codes });
    },
    async keyFromCode(proof) {
      return (await post<{ keyCopy: string }>('/recovery/key', { proof })).keyCopy;
    },
    async claimThisMac() {
      await post('/this-mac');
    },
  };
}

/** Sign in to a cloud with a recovery code's proof (no token yet); the Mac comes back detached. */
export async function recoverWithCode(url: string, proof: string, deviceName: string, fetchImpl: typeof fetch = fetch): Promise<{ token: string; keyCopy: string | null }> {
  let res: Response;
  try {
    res = await fetchImpl(`${url.replace(/\/+$/, '')}/api/cloud/v1/recover`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ proof, deviceName }),
    });
  } catch (e) {
    throw new CloudBackupError('offline', `Booth Cloud can’t be reached: ${message(e)}`);
  }
  let data: { token?: string; keyCopy?: string | null; error?: string } | null = null;
  try { data = await res.json(); } catch { data = null; }
  const err = errorFor(res.status, data);
  if (err) throw err;
  return { token: data!.token!, keyCopy: data!.keyCopy ?? null };
}
