import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import {
  readArtistDetail, readArtists, readAttention, readGenres, readMembership, readPlaylistDetail, readPlaylists,
  readReleaseDetail, readReleases, readSyncRuns, readTrackDetail, readTrackIds, readTracks, type ReadResult,
} from '../src/lib/server/api/reads';
import { validateEditBody } from '../src/lib/server/edits/validate';
import { editFailure, planEdit } from './editRoutes';
import { openLibrary } from './library';
import { MAX_DEVICE_NAME, openStore, type Device } from './store';

/**
 * Booth Cloud. Holds the latest library snapshot from the Mac plus a log of
 * edits, answers the phone app at the desktop's own paths, and keeps the sync
 * endpoints to the Mac under /api/cloud/v1. Plain Bun; run with
 * `bun cloud/server.ts`.
 *
 * It faces the internet: every request body is size-capped, failed sign-in
 * attempts are rate limited, and nothing a client sends (bodies, tokens,
 * codes) is ever logged.
 */

/** Anything at all under these needs the Mac: playback, recording, file moves, backups. */
const ALWAYS_NEEDS_MAC = /^\/api\/(stream|recordings|takeover|handover|backup)(\/|$)/;
/** Writes here need the Mac (files, tags, syncs, settings); reads fall through to the library or 404. */
const WRITES_NEED_MAC =
  /^\/api\/(library\/(tracks|releases)\/[^/]+\/(name|cover)|playlists\/[^/]+\/(cover|copy)|sources\/[^/]+\/sync|attention\/bulk|genres\/colors\/reassign|setup|settings|folders|pick-folder|bandcamp|desktop|discogs)(\/|$)/;
const IMAGE_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

const MiB = 1024 * 1024;
export const LIMITS = { json: MiB, art: 20 * MiB, snapshot: 1024 * MiB, editsPerPost: 500 };
const MIN_SETUP_SECRET = 32;
/** Failed attempts allowed per minute on the sign-in routes, from one address and overall. */
const ATTEMPTS = { window: 60_000, perAddress: 10, overall: 60 };
const RATE_LIMITED = new Set(['/api/cloud/v1/setup', '/api/cloud/v1/recover', '/api/cloud/v1/pair/claim']);

const TOO_LARGE = Symbol('too large');
type Body = Uint8Array | typeof TOO_LARGE;
interface Peer { requestIP(req: Request): { address: string } | null; timeout?(req: Request, seconds: number): void }

/** The request body, or TOO_LARGE past `max` bytes (by its declared length or as it streams in). */
async function readCapped(req: Request, max: number): Promise<Body> {
  const declared = req.headers.get('content-length');
  const length = declared === null ? NaN : Number(declared);
  if (Number.isFinite(length) && length > max) return TOO_LARGE;
  if (!req.body) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return TOO_LARGE;
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/** A small JSON body: the value, null when it isn't JSON, or TOO_LARGE. */
async function readJson(req: Request): Promise<any> {
  const bytes = await readCapped(req, LIMITS.json);
  if (bytes === TOO_LARGE) return TOO_LARGE;
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
}

function decodeName(raw: string): string | null {
  try {
    const name = decodeURIComponent(raw);
    return SAFE_NAME.test(name) ? name : null;
  } catch {
    return null;
  }
}

/** Failed attempts in the last minute, per route: by address and in all. Memory stays bounded by the caps. */
function attemptLimiter(now: () => Date) {
  const routes = new Map<string, { all: number[]; byAddress: Map<string, number[]> }>();
  const recent = (list: number[], t: number) => { while (list.length && list[0] <= t - ATTEMPTS.window) list.shift(); return list; };
  const route = (r: string) => {
    let s = routes.get(r);
    if (!s) routes.set(r, (s = { all: [], byAddress: new Map() }));
    return s;
  };
  return {
    blocked(r: string, address: string): boolean {
      const t = now().getTime();
      const s = route(r);
      if (s.byAddress.size > 4 * ATTEMPTS.overall) {
        for (const [a, list] of s.byAddress) if (!recent(list, t).length) s.byAddress.delete(a);
      }
      return recent(s.all, t).length >= ATTEMPTS.overall || recent(s.byAddress.get(address) ?? [], t).length >= ATTEMPTS.perAddress;
    },
    /** Count an attempt before doing the work (so concurrent attempts can't slip past the cap); returns how to take it back on success. */
    attempt(r: string, address: string): () => void {
      const t = now().getTime();
      const s = route(r);
      s.all.push(t);
      const list = s.byAddress.get(address) ?? [];
      list.push(t);
      s.byAddress.set(address, list);
      return () => {
        const drop = (l: number[]) => { const i = l.lastIndexOf(t); if (i >= 0) l.splice(i, 1); };
        drop(s.all);
        drop(list);
      };
    },
  };
}

export function createCloud(opts: { dataDir: string; migrationsDir: string; setupSecret?: string; publicDir?: string; now?: () => Date }) {
  if (opts.setupSecret !== undefined && opts.setupSecret.length < MIN_SETUP_SECRET) {
    throw new Error(`the setup secret must be at least ${MIN_SETUP_SECRET} characters`);
  }
  mkdirSync(opts.dataDir, { recursive: true });
  const artDir = join(opts.dataDir, 'artwork');
  mkdirSync(artDir, { recursive: true });
  const now = opts.now ?? (() => new Date());
  const store = openStore(join(opts.dataDir, 'cloud.db'));
  const library = openLibrary({ dir: opts.dataDir, migrationsDir: opts.migrationsDir, store });
  const events = new EventTarget();
  const notify = (kind: 'edit' | 'snapshot', id?: number) => events.dispatchEvent(new CustomEvent('change', { detail: { kind, id } }));
  const attempts = attemptLimiter(now);

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const fromRead = (r: ReadResult) => json(r.status, r.body);
  const tooLarge = () => json(413, { error: 'too_large' });
  const needsMac = () => json(409, { error: 'needs_mac', message: 'This needs your Mac.' });

  function tokenOf(req: Request): { token: string; byCookie: boolean } | null {
    const auth = req.headers.get('authorization');
    if (auth?.startsWith('Bearer ')) return { token: auth.slice(7), byCookie: false };
    const cookie = req.headers.get('cookie')?.match(/(?:^|;\s*)booth_token=([^;]+)/);
    if (!cookie) return null;
    try { return { token: decodeURIComponent(cookie[1]), byCookie: true }; } catch { return null; }
  }

  /** https when the request is, or when the proxy in front (Fly) terminated TLS for it. */
  const isHttps = (req: Request, url: URL) => url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';

  /**
   * A write signed in by cookie must come from the app's own pages: a browser
   * sends the cookie on another site's form posts too. Bearer requests can't be
   * forged that way and are exempt.
   */
  function crossSite(req: Request, url: URL): boolean {
    const site = req.headers.get('sec-fetch-site');
    if (site === 'cross-site' || site === 'same-site') return true;
    const origin = req.headers.get('origin');
    if (origin === null) return false;
    return origin !== `${isHttps(req, url) ? 'https:' : 'http:'}//${url.host}`;
  }

  function clientAddress(req: Request, peer?: Peer): string {
    const fly = req.headers.get('fly-client-ip')?.trim();
    if (fly) return fly;
    const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwarded) return forwarded;
    return peer?.requestIP(req)?.address ?? 'unknown';
  }

  const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback);
  const deviceName = (v: unknown, fallback: string) => str(v, fallback).slice(0, MAX_DEVICE_NAME);

  /** The routes that need no sign-in. Each answers 200 on success; anything else counts as a failed attempt. */
  async function signIn(req: Request, url: URL): Promise<Response> {
    const path = url.pathname;
    const b = await readJson(req);
    if (b === TOO_LARGE) return tooLarge();
    if (path === '/api/cloud/v1/setup') {
      const r = store.setup(str(b?.secret, ''), opts.setupSecret, deviceName(b?.deviceName, 'Mac'), now());
      return r.ok ? json(200, { token: r.token, recoveryCodes: r.recoveryCodes }) : json(r.status, { error: r.error });
    }
    if (path === '/api/cloud/v1/recover') {
      const r = store.recover(str(b?.code, ''), deviceName(b?.deviceName, 'Mac'), now());
      return r ? json(200, r) : json(403, { error: 'that recovery code is not valid' });
    }
    const r = store.claimPairingCode(str(b?.code, ''), deviceName(b?.deviceName, 'Phone'), now());
    if (!r) return json(403, { error: 'that code has expired or was already used' });
    const secure = isHttps(req, url) ? '; Secure' : '';
    return json(200, { token: r.token }, { 'set-cookie': `booth_token=${encodeURIComponent(r.token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=7776000${secure}` });
  }

  async function handle(req: Request, peer?: Peer): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    if (method === 'POST' && RATE_LIMITED.has(path)) {
      const address = clientAddress(req, peer);
      if (attempts.blocked(path, address)) return json(429, { error: 'too_many_attempts' });
      const succeeded = attempts.attempt(path, address);
      const res = await signIn(req, url);
      if (res.status === 200) succeeded();
      return res;
    }

    if (path !== '/api' && !path.startsWith('/api/')) return serveStatic(req, path);

    const auth = tokenOf(req);
    const device = auth ? store.authenticate(auth.token, now()) : null;
    if (!device) return json(401, { error: 'signed_out' });
    if (auth!.byCookie && method !== 'GET' && method !== 'HEAD' && crossSite(req, url)) return json(403, { error: 'cross_site' });

    if (path.startsWith('/api/cloud/v1/')) {
      // The Mac compares this with its own: across versions, edit kinds may differ.
      const res = await syncEndpoint(req, url, device, peer);
      res.headers.set('booth-migration', library.migration);
      return res;
    }

    if (path.startsWith('/api/artwork/') && method === 'GET') {
      const name = decodeName(path.slice('/api/artwork/'.length));
      if (!name) return json(400, { message: 'Invalid filename' });
      const file = join(artDir, name);
      if (!existsSync(file)) return json(404, { message: 'Not found' });
      return new Response(readFileSync(file), {
        headers: { 'content-type': IMAGE_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
      });
    }

    if (ALWAYS_NEEDS_MAC.test(path)) return needsMac();
    if (method !== 'GET' && WRITES_NEED_MAC.test(path)) return needsMac();

    const db = library.db();
    if (!db) return json(503, { error: 'waiting_for_mac', message: 'Waiting for your Mac to send the library.' });

    if (method === 'GET') {
      const r = libraryRead(db, path, url);
      return r ? fromRead(r) : json(404, { message: 'Not found' });
    }
    const b = await readJson(req);
    if (b === TOO_LARGE) return tooLarge();
    const plan = planEdit(db, method, path, b);
    if (!plan) return json(404, { message: 'Not found' });
    if (plan.kind === 'error') return json(plan.status, plan.body);
    // Check every body before logging any, so a request is refused whole rather than half-applied.
    for (const body of plan.bodies) {
      const v = validateEditBody(body);
      if (!v.ok) {
        const r = editFailure(plan, [{ status: 'invalid', reason: v.error }])!;
        return json(r.status, r.body);
      }
    }
    // The person did this here, now: it applies, as the desktop's own edits do there.
    const results = library.applyAsPerson(plan.bodies, device, now());
    for (const r of results) if (r.id !== null) notify('edit', r.id);
    const out = editFailure(plan, results) ?? plan.respond(db, results);
    return json(out.status, out.body);
  }

  function libraryRead(db: Database, path: string, url: URL): ReadResult | null {
    let g: RegExpMatchArray | null;
    if (path === '/api/library/releases') return readReleases(db, url);
    if (path === '/api/library/tracks') return readTracks(db, url);
    if (path === '/api/library/artists') return readArtists(db, url);
    if (path === '/api/library/tracks/ids') return readTrackIds(db, url);
    if (path === '/api/library/membership') return readMembership(db, url);
    if ((g = path.match(/^\/api\/library\/releases\/([^/]+)$/))) return readReleaseDetail(db, g[1]);
    if ((g = path.match(/^\/api\/library\/tracks\/([^/]+)$/))) return readTrackDetail(db, g[1]);
    if ((g = path.match(/^\/api\/library\/artists\/([^/]+)$/))) return readArtistDetail(db, g[1]);
    if (path === '/api/attention') return readAttention(db, url);
    if (path === '/api/genres') return readGenres(db);
    if (path === '/api/playlists') return readPlaylists(db);
    if ((g = path.match(/^\/api\/playlists\/([^/]+)$/))) return readPlaylistDetail(db, g[1]);
    if ((g = path.match(/^\/api\/sources\/([^/]+)\/runs$/))) {
      const known = !!db.prepare(`SELECT 1 FROM source_state WHERE source = ? UNION SELECT 1 FROM sync_run WHERE source = ?`).get(g[1], g[1]);
      return readSyncRuns(db, g[1], url, known);
    }
    return null;
  }

  /** Edits from devices other than the desktop that the Mac hasn't acknowledged yet. */
  function waitingForMac(): number {
    let after = store.desktopAck().id;
    let n = 0;
    for (;;) {
      const batch = store.editsAfter(after, 1000);
      if (!batch.length) return n;
      for (const e of batch) if (e.origin !== 'desktop') n++;
      after = batch[batch.length - 1].id;
    }
  }

  async function syncEndpoint(req: Request, url: URL, device: Device, peer?: Peer): Promise<Response> {
    const path = url.pathname.slice('/api/cloud/v1'.length);
    const method = req.method;
    const isDesktop = device.kind === 'desktop';
    const desktopOnly = () => json(403, { error: 'desktop_only' });
    let g: RegExpMatchArray | null;

    if (path === '/devices' && method === 'GET') return json(200, { devices: store.listDevices() });
    if (path === '/status' && method === 'GET') {
      const info = library.snapshotInfo();
      const ack = store.desktopAck();
      return json(200, {
        snapshotAt: info?.at ?? null, migration: info?.migration ?? null, editsThrough: info?.editsThrough ?? 0,
        latestEditId: store.latestEditId(), waitingForMac: waitingForMac(), desktopAckAt: ack.at,
      });
    }
    if (path === '/events' && method === 'GET') return eventStream(req, device, peer);
    // Everything below is the Mac's alone.
    const known =
      (path === '/pair' && method === 'POST') ||
      (/^\/devices\/[^/]+$/.test(path) && method === 'DELETE') ||
      (path === '/snapshot' && method === 'PUT') ||
      (path === '/artwork/check' && method === 'POST') ||
      (/^\/artwork\/[^/]+$/.test(path) && method === 'PUT') ||
      (path === '/edits' && method === 'GET') ||
      (path === '/edits' && method === 'POST') ||
      (path === '/edits/ack' && method === 'POST');
    if (!known) return json(404, { error: 'not found' });
    if (!isDesktop) return desktopOnly();

    if (path === '/pair') return json(200, store.createPairingCode(now()));
    if ((g = path.match(/^\/devices\/([^/]+)$/))) {
      if (!store.revokeDevice(g[1], now())) return json(404, { error: 'not found' });
      for (const stop of [...(streams.get(g[1]) ?? [])]) stop();
      return json(200, { ok: true });
    }
    if (path === '/snapshot') {
      const migration = req.headers.get('booth-migration') ?? '';
      const rawThrough = req.headers.get('booth-edits-through') ?? '0';
      if (!/^\d+$/.test(rawThrough)) return json(400, { error: 'invalid edit marker' });
      const bytes = await readCapped(req, LIMITS.snapshot);
      if (bytes === TOO_LARGE) return tooLarge();
      const r = library.acceptSnapshot(bytes, migration, Number(rawThrough), now());
      if (!r.ok) return json(r.status, { error: r.error, ...(r.cloud ? { cloud: r.cloud } : {}) });
      notify('snapshot');
      return json(200, r);
    }
    if (path === '/artwork/check') {
      const b = await readJson(req);
      if (b === TOO_LARGE) return tooLarge();
      const files: unknown[] = Array.isArray(b?.files) ? b.files : [];
      const missing = files.filter((f): f is { name: string; size: number; mtimeMs: number } => {
        const o = f as { name?: unknown; size?: unknown; mtimeMs?: unknown } | null;
        if (typeof o?.name !== 'string' || !SAFE_NAME.test(o.name)) return false;
        const p = join(artDir, o.name);
        if (!existsSync(p)) return true;
        const st = statSync(p);
        return st.size !== o.size || Math.floor(st.mtimeMs) !== Math.floor(Number(o.mtimeMs));
      }).map((f) => f.name);
      return json(200, { missing });
    }
    if ((g = path.match(/^\/artwork\/([^/]+)$/))) {
      const name = decodeName(g[1]);
      if (!name) return json(400, { error: 'bad name' });
      const bytes = await readCapped(req, LIMITS.art);
      if (bytes === TOO_LARGE) return tooLarge();
      // Write beside, then move into place, so a reader never sees half a file.
      const p = join(artDir, name);
      const tmp = join(artDir, `.incoming-${crypto.randomUUID()}`);
      try {
        writeFileSync(tmp, bytes);
        const mtime = Number(req.headers.get('booth-mtime'));
        if (Number.isFinite(mtime) && mtime > 0) utimesSync(tmp, new Date(mtime), new Date(mtime));
        renameSync(tmp, p);
      } finally {
        rmSync(tmp, { force: true });
      }
      return json(200, { ok: true });
    }
    if (path === '/edits' && method === 'POST') {
      const b = await readJson(req);
      if (b === TOO_LARGE) return tooLarge();
      if (!Array.isArray(b?.entries)) return json(400, { error: 'entries array required' });
      if (b.entries.length > LIMITS.editsPerPost) return json(413, { error: `at most ${LIMITS.editsPerPost} entries per request` });
      const entries = (b.entries as unknown[]).map((e) => (e && typeof e === 'object' ? (e as { at: string; body: unknown }) : { at: '', body: null }));
      const results = library.applyIncoming(entries, device);
      for (const r of results) if (r.id !== null) notify('edit', r.id);
      return json(200, { results });
    }
    if (path === '/edits' && method === 'GET') {
      const raw = url.searchParams.get('after') ?? '0';
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return json(400, { error: 'after must be a non-negative integer' });
      return json(200, { entries: store.editsAfter(Number(raw), 500), latest: store.latestEditId() });
    }
    // '/edits/ack'
    const b = await readJson(req);
    if (b === TOO_LARGE) return tooLarge();
    if (typeof b?.through !== 'number' || !Number.isSafeInteger(b.through) || b.through < 0) return json(400, { error: 'through must be a non-negative integer' });
    store.setDesktopAck(b.through, now());
    store.pruneEdits(new Date(now().getTime() - 30 * 86_400_000));
    return json(200, { ok: true });
  }

  /** Open event streams, by device, so revoking a device (or closing the cloud) ends them. */
  const streams = new Map<string, Set<() => void>>();

  function eventStream(req: Request, device: Device, peer?: Peer): Response {
    // This one request may idle as long as it likes; every other connection keeps the normal timeout.
    peer?.timeout?.(req, 0);
    let stop = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        let open = true;
        const send = (text: string) => { if (open) { try { controller.enqueue(enc.encode(text)); } catch { stop(); } } };
        const listener = (e: Event) => send(`event: change\ndata: ${JSON.stringify((e as CustomEvent).detail)}\n\n`);
        const ping = setInterval(() => send(': ping\n\n'), 25_000);
        const mine = streams.get(device.id) ?? new Set();
        streams.set(device.id, mine);
        stop = () => {
          if (!open) return;
          open = false;
          clearInterval(ping);
          events.removeEventListener('change', listener);
          mine.delete(stop);
          if (!mine.size) streams.delete(device.id);
          try { controller.close(); } catch { /* already closed */ }
        };
        mine.add(stop);
        events.addEventListener('change', listener);
        req.signal.addEventListener('abort', () => stop());
      },
      cancel() { stop(); },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
  }

  function serveStatic(req: Request, path: string): Response {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    if (!opts.publicDir) return new Response('Not found', { status: 404 });
    const root = resolve(opts.publicDir);
    let rel: string;
    try { rel = decodeURIComponent(path); } catch { return new Response('Bad path', { status: 400 }); }
    if (rel.includes('..') || rel.includes('\0')) return new Response('Bad path', { status: 400 });
    const file = resolve(root, `.${rel.endsWith('/') ? `${rel}index.html` : rel}`);
    if (file !== root && !file.startsWith(root + sep)) return new Response('Bad path', { status: 400 });
    if (existsSync(file) && statSync(file).isFile()) return new Response(Bun.file(file));
    const index = join(root, 'index.html');
    return existsSync(index) ? new Response(Bun.file(index)) : new Response('Not found', { status: 404 });
  }

  return {
    /** Bun.serve passes itself as `peer`, for the socket address when no proxy header names the client. */
    async fetch(req: Request, peer?: Peer): Promise<Response> {
      let res: Response;
      try {
        res = await handle(req, peer);
      } catch (e) {
        // The path and the error only: never the body, a token or a code.
        console.error(`[cloud] ${req.method} ${new URL(req.url).pathname} failed: ${e instanceof Error ? e.message : String(e)}`);
        res = new Response(JSON.stringify({ error: 'internal' }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
      res.headers.set('booth-api', '1');
      return res;
    },
    events,
    /** Event streams open now, across devices. */
    openStreams: () => [...streams.values()].reduce((n, set) => n + set.size, 0),
    close() {
      for (const set of [...streams.values()]) for (const stop of [...set]) stop();
      library.close();
      store.close();
    },
  };
}

if (import.meta.main) {
  const dataDir = process.env.BOOTH_CLOUD_DATA ?? join(process.cwd(), 'cloud-data');
  const cloud = createCloud({
    dataDir,
    migrationsDir: join(import.meta.dir, '..', 'src', 'lib', 'server', 'db', 'migrations'),
    setupSecret: process.env.BOOTH_CLOUD_SETUP_SECRET || undefined,
    publicDir: process.env.BOOTH_CLOUD_PUBLIC ?? join(import.meta.dir, 'public'),
  });
  const port = Number(process.env.PORT ?? 8787);
  // Bun's own cap must sit above the snapshot cap, or big uploads are cut off before ours applies.
  Bun.serve({ port, fetch: (req, server) => cloud.fetch(req, server), idleTimeout: 60, maxRequestBodySize: LIMITS.snapshot + MiB });
  console.log(`[cloud] listening on :${port}, data in ${dataDir}`);
}
