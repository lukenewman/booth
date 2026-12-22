import type { Database } from 'bun:sqlite';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import {
  readArtistDetail, readArtists, readAttention, readGenres, readMembership, readPlaylistDetail, readPlaylists,
  readReleaseDetail, readReleases, readSources, readSyncRuns, readTrackDetail, readTrackIds, readTracks, type ReadResult,
} from '../src/lib/server/api/reads';
import { validateEditBody } from '../src/lib/server/edits/validate';
import { backupRoutes, housekeeping, housekeepingDue } from './backupRoutes';
import { readCapped, TOO_LARGE } from './body';
import { cloudDiscogs, DISCOGS_PATHS } from './discogs';
import { editFailure, planEdit } from './editRoutes';
import { openLibrary } from './library';
import { createStorage, storageConfigFromEnv, type ObjectStorage } from './storage';
import { MAX_DEVICE_NAME, openStore, type Device } from './store';
import { linear, linearConfigFromEnv, type LinearConfig } from './feedback/linear';
import { feedbackRoutes } from './feedback/routes';
import { usageRoutes } from './usage/routes';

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
  /^\/api\/(library\/(tracks|releases)\/[^/]+\/(name|cover)|playlists\/[^/]+\/(cover|copy)|sources\/[^/]+\/sync|attention\/bulk|genres\/colors\/reassign|setup|settings|folders|pick-folder|bandcamp|desktop)(\/|$)/;
const IMAGE_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

const MiB = 1024 * 1024;
export const LIMITS = { json: MiB, art: 20 * MiB, snapshot: 1024 * MiB, editsPerPost: 500 };
const MIN_SETUP_SECRET = 32;
/**
 * Failed attempts allowed per minute on the sign-in routes, from one address and overall. Pairing
 * gets more room overall (a typo'd code is common, and its codes expire in minutes); the setup
 * secret and recovery codes are long-lived, so guessing at them is held tighter.
 */
const ATTEMPTS = { window: 60_000, perAddress: 10 };
const LOGIN_OPTIONS = '/api/cloud/v1/passkey/login/options';
const LOGIN_VERIFY = '/api/cloud/v1/passkey/login/verify';
/** Spending a recovery code for its key copy: signed in, but a code guess all the same. */
const RECOVERY_KEY = '/api/cloud/v1/recovery/key';
const WAKE = '/api/cloud/v1/wake';
const OVERALL: Record<string, number> = {
  '/api/cloud/v1/setup': 30, '/api/cloud/v1/recover': 30, '/api/cloud/v1/pair/claim': 120, [RECOVERY_KEY]: 30,
  // Asking for a passkey challenge always counts (it never fails, and each one is held in memory).
  [LOGIN_OPTIONS]: 120, [LOGIN_VERIFY]: 120,
};
/** Passkey challenges: answered within five minutes, once; at most this many held at a time. */
const CHALLENGE_MS = 5 * 60_000;
const MAX_CHALLENGES = 1000;
/**
 * What a detached desktop (signed in by recovery, not yet "this is my Mac now") may call under
 * /api/cloud/v1: reads only, so a test restore can't push a snapshot, take phone edits, move the
 * deletion clock or touch the recovery codes. Elsewhere under /api it may only GET.
 */
const DETACHED_MAY = new Set([
  'GET /status', 'GET /devices', 'POST /backup/exists', 'POST /backup/download', 'GET /backup/snapshots',
  'GET /backup/state', 'GET /recovery', 'POST /this-mac',
]);
const PROOF = /^[0-9a-f]{64}$/;

/** The page's own inline scripts, by hash: SvelteKit's static build boots from one in index.html. */
function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(m[1]) || !m[2]) continue;
    hashes.push(`'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`);
  }
  return hashes;
}

function contentSecurityPolicy(scriptHashes: string[]): string {
  return [
    "default-src 'self'",
    ['script-src', "'self'", ...scriptHashes].join(' '),
    // Svelte renders style attributes (app.html's display: contents wrapper) and its transitions add
    // <style> elements at run time; neither can be hashed ahead of time, and styles can't run code.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    // A release's YouTube videos, embedded privacy-enhanced (ReleaseDetail).
    'frame-src https://www.youtube-nocookie.com',
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');
}

/** SvelteKit's hashed build output: each file's name changes with its content. */
const IMMUTABLE = '/_app/immutable/';

interface Peer { requestIP(req: Request): { address: string } | null; timeout?(req: Request, seconds: number): void }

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
      if (s.byAddress.size > 4 * OVERALL[r]) {
        for (const [a, list] of s.byAddress) if (!recent(list, t).length) s.byAddress.delete(a);
      }
      return recent(s.all, t).length >= OVERALL[r] || recent(s.byAddress.get(address) ?? [], t).length >= ATTEMPTS.perAddress;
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

/**
 * Pending passkey challenges, in memory: each is taken once, lapses after `ttlMs`, and past `max`
 * the oldest is dropped, so asking for challenges can't grow memory without bound.
 */
export function challengeStore(o: { max: number; ttlMs: number; now: () => number }) {
  const pending = new Map<string, { challenge: string; expires: number }>();
  return {
    put(key: string, challenge: string): void {
      const t = o.now();
      for (const [k, v] of pending) if (v.expires <= t) pending.delete(k);
      pending.delete(key);
      while (pending.size >= o.max) pending.delete(pending.keys().next().value!);
      pending.set(key, { challenge, expires: t + o.ttlMs });
    },
    take(key: string): string | null {
      const v = pending.get(key);
      if (!v) return null;
      pending.delete(key);
      return v.expires > o.now() ? v.challenge : null;
    },
    size: () => pending.size,
  };
}

export function createCloud(opts: {
  dataDir: string; migrationsDir: string; setupSecret?: string; publicDir?: string; now?: () => Date;
  /** Behind Fly's proxy, which sets Fly-Client-IP itself; anywhere else that header is the client's to forge. */
  behindFly?: boolean;
  /**
   * The public origin (BOOTH_CLOUD_ORIGIN), e.g. https://booth.example: passkeys are bound to its
   * hostname and only accepted from it exactly. Without it, each request's own origin (development).
   */
  origin?: string;
  /** Booth Cloud's own Discogs token (BOOTH_CLOUD_DISCOGS_TOKEN). Without it, the Discogs routes need the Mac. */
  discogsToken?: string;
  /** Stands in for fetch on Discogs requests (tests: a fake Discogs). */
  discogsFetch?: typeof fetch;
  /** The cloud backup bucket (BOOTH_CLOUD_B2_*). Without it, the backup routes answer 503 no_storage. */
  storage?: ObjectStorage;
  /**
   * Takes every copy's anonymous usage numbers and shows them to whoever holds this token
   * (BOOTH_CLOUD_USAGE_TOKEN). It belongs to whoever runs the service, not to any account.
   */
  usageToken?: string;
  /** Turns messages sent from the app into Linear tickets (BOOTH_CLOUD_LINEAR_*). The service's, like the usage numbers. */
  linear?: LinearConfig;
  /** Stands in for fetch on Linear requests (tests: a fake Linear). */
  linearFetch?: typeof fetch;
}) {
  if (opts.origin !== undefined) {
    let parsed: URL | null = null;
    try { parsed = new URL(opts.origin); } catch { /* reported below */ }
    if (!parsed || parsed.origin !== opts.origin) throw new Error(`the origin must be a bare origin like https://booth.example, not ${JSON.stringify(opts.origin)}`);
  }
  if (opts.setupSecret !== undefined && opts.setupSecret.length < MIN_SETUP_SECRET) {
    throw new Error(`the setup secret must be at least ${MIN_SETUP_SECRET} characters`);
  }
  mkdirSync(opts.dataDir, { recursive: true });
  const artDir = join(opts.dataDir, 'artwork');
  mkdirSync(artDir, { recursive: true });
  // Uploads cut short (a crash mid-write) leave their temp file; none is in flight yet.
  for (const f of readdirSync(artDir)) if (f.startsWith('.incoming-')) rmSync(join(artDir, f), { force: true });
  const now = opts.now ?? (() => new Date());
  const store = openStore(join(opts.dataDir, 'cloud.db'));
  const library = openLibrary({ dir: opts.dataDir, migrationsDir: opts.migrationsDir, store });
  const events = new EventTarget();
  /** `device`: who made the edit, so a device can skip the echo of its own (a snapshot has none). */
  const notify = (kind: 'edit' | 'snapshot', id?: number, device?: string) => events.dispatchEvent(new CustomEvent('change', { detail: { kind, id, device } }));
  const attempts = attemptLimiter(now);
  const challenges = challengeStore({ max: MAX_CHALLENGES, ttlMs: CHALLENGE_MS, now: () => now().getTime() });
  const usage = opts.usageToken ? usageRoutes({ dataDir: opts.dataDir, adminToken: opts.usageToken, now }) : null;
  const feedback = opts.linear ? feedbackRoutes({ dataDir: opts.dataDir, tickets: linear({ ...opts.linear, fetch: opts.linearFetch }), now }) : null;
  const discogs = opts.discogsToken ? cloudDiscogs({ token: opts.discogsToken, fetch: opts.discogsFetch }) : null;
  const backup = backupRoutes({
    store, storage: opts.storage ?? null, now,
    onSignedOut: (ids) => { for (const id of ids) for (const stop of [...(streams.get(id) ?? [])]) stop(); },
    readJson: async (req) => { const b = await readJson(req); return b === TOO_LARGE ? null : b; },
  });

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
   * A write signed in by cookie must come from the app's own pages (the pinned origin when set): a browser
   * sends the cookie on another site's form posts too. Bearer requests can't be
   * forged that way and are exempt.
   */
  function crossSite(req: Request, url: URL): boolean {
    const site = req.headers.get('sec-fetch-site');
    if (site === 'cross-site' || site === 'same-site') return true;
    const origin = req.headers.get('origin');
    if (origin === null) return false;
    // Pinned, it is the only page origin there is: behind Fly the request itself arrives as plain http.
    if (opts.origin) return origin !== opts.origin;
    return origin !== `${isHttps(req, url) ? 'https:' : 'http:'}//${url.host}`;
  }

  /**
   * Who to count an attempt against. Fly-Client-IP only when Fly's proxy is the one setting it;
   * X-Forwarded-For never (a client can prepend anything). Otherwise the socket's own address.
   */
  function clientAddress(req: Request, peer?: Peer): string {
    const fly = opts.behindFly ? req.headers.get('fly-client-ip')?.trim() : undefined;
    if (fly) return fly;
    return peer?.requestIP(req)?.address ?? 'unknown';
  }

  /** Where passkeys are used: the configured origin, else the request's (x-forwarded-proto only behind Fly). */
  function passkeyOrigin(req: Request, url: URL): { origin: string; rpID: string } {
    if (opts.origin) return { origin: opts.origin, rpID: new URL(opts.origin).hostname };
    const https = url.protocol === 'https:' || (!!opts.behindFly && req.headers.get('x-forwarded-proto') === 'https');
    return { origin: `${https ? 'https:' : 'http:'}//${url.host}`, rpID: url.hostname };
  }

  /** The token as an HttpOnly cookie; in the body too only when a native app asks for it. */
  function signedIn(req: Request, url: URL, token: string, returnToken: unknown): Response {
    const secure = isHttps(req, url) ? '; Secure' : '';
    // A browser keeps the token only in the HttpOnly cookie, out of reach of page scripts; a native
    // app, which has no cookie jar to lean on, asks for it in the body.
    return json(200, returnToken === true ? { token } : { ok: true }, { 'set-cookie': `booth_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=7776000${secure}` });
  }

  /** A refusal, logged with a fixed reason only: never the credential id, the challenge or anything the caller sent. */
  const passkeyRefused = (reason?: string) => {
    if (reason) console.warn(`[cloud] ${reason}`);
    return json(403, { error: 'passkey_refused' });
  };

  /** Sign in with a passkey: the challenge is spent before checking, and the library's errors (which quote challenges) are never logged. */
  async function passkeyLogin(req: Request, url: URL, b: any): Promise<Response> {
    const { origin, rpID } = passkeyOrigin(req, url);
    if (url.pathname === LOGIN_OPTIONS) {
      const options = await generateAuthenticationOptions({ rpID, allowCredentials: [], userVerification: 'preferred' });
      const challengeId = crypto.randomUUID();
      challenges.put(`login:${challengeId}`, options.challenge);
      return json(200, { challengeId, options });
    }
    const challenge = typeof b?.challengeId === 'string' ? challenges.take(`login:${b.challengeId}`) : null;
    const credential = b?.credential;
    if (!challenge) return passkeyRefused('passkey sign-in refused: no or expired challenge');
    if (typeof credential?.id !== 'string') return passkeyRefused('passkey sign-in refused: no credential');
    const passkey = store.passkeyById(credential.id);
    if (!passkey) return passkeyRefused('passkey sign-in refused: unknown or revoked passkey');
    // A discoverable credential names its user: it must be the device the passkey belongs to.
    const handle = credential.response?.userHandle;
    if (handle !== undefined && handle !== null && handle !== Buffer.from(passkey.deviceId).toString('base64url')) return passkeyRefused('passkey sign-in refused: user handle mismatch');
    let newCounter: number;
    try {
      const v = await verifyAuthenticationResponse({
        response: credential, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
        credential: { id: credential.id, publicKey: new Uint8Array(passkey.publicKey), counter: passkey.counter, transports: passkey.transports as AuthenticatorTransportFuture[] | undefined },
      });
      if (!v.verified) throw new Error('not verified');
      newCounter = v.authenticationInfo.newCounter;
    } catch {
      // A fixed reason only: the library's messages quote the challenge.
      return passkeyRefused('passkey sign-in refused: verification failed');
    }
    // Conditional on the stored count, so two sign-ins racing with one assertion can't both win.
    if (!store.updatePasskeyCounter(credential.id, newCounter)) return passkeyRefused();
    const token = store.mintToken(passkey.deviceId, now());
    return token ? signedIn(req, url, token, b?.returnToken) : passkeyRefused();
  }

  /** A signed-in phone adds a passkey to itself. */
  async function passkeyRegister(req: Request, url: URL, device: Device): Promise<Response> {
    if (device.kind !== 'phone') return json(403, { error: 'phone_only' });
    const { origin, rpID } = passkeyOrigin(req, url);
    if (url.pathname.endsWith('/options')) {
      const options = await generateRegistrationOptions({
        rpName: 'Booth', rpID, userID: new TextEncoder().encode(device.id), userName: device.name, userDisplayName: device.name,
        excludeCredentials: store.passkeysOf(device.id).map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransportFuture[] | undefined })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
        attestationType: 'none',
      });
      challenges.put(`register:${device.id}`, options.challenge);
      return json(200, options);
    }
    const b = await readJson(req);
    if (b === TOO_LARGE) return tooLarge();
    const challenge = challenges.take(`register:${device.id}`);
    if (!challenge) return passkeyRefused('passkey registration refused: no or expired challenge');
    if (!b?.credential) return passkeyRefused('passkey registration refused: no credential');
    let cred: { id: string; publicKey: Uint8Array; counter: number; transports?: string[] };
    try {
      const v = await verifyRegistrationResponse({ response: b.credential, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false });
      if (!v.verified) throw new Error('not verified');
      cred = v.registrationInfo.credential;
    } catch {
      // A fixed reason only: the library's messages quote the challenge.
      return passkeyRefused('passkey registration refused: verification failed');
    }
    // Outside the catch: a database failure is a 500 through the normal crash path, not a refusal.
    if (!store.addPasskey(device.id, cred, now())) return json(409, { error: 'passkey_exists' });
    return json(200, { ok: true });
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
      // A Mac-made code arrives as its proof; the cloud's own codes as typed.
      const input = typeof b?.proof === 'string' && PROOF.test(b.proof) ? { proof: b.proof as string } : { code: str(b?.code, '') };
      const r = store.recover(input, deviceName(b?.deviceName, 'Mac'), now());
      return r ? json(200, r) : json(403, { error: 'that recovery code is not valid' });
    }
    if (path === RECOVERY_KEY) {
      const auth = tokenOf(req);
      const device = auth ? store.authenticate(auth.token, now()) : null;
      if (!device) return json(401, { error: 'signed_out' });
      if (device.kind !== 'desktop') return json(403, { error: 'desktop_only' });
      if (store.isDetached(device.id)) return json(409, { error: 'detached' });
      const keyCopy = typeof b?.proof === 'string' && PROOF.test(b.proof) ? store.spendForKey(b.proof, now()) : null;
      return keyCopy ? json(200, { keyCopy }) : json(403, { error: 'that recovery code is not valid' });
    }
    if (path === LOGIN_OPTIONS || path === LOGIN_VERIFY) return passkeyLogin(req, url, b);
    const r = store.claimPairingCode(str(b?.code, ''), deviceName(b?.deviceName, 'Phone'), now());
    if (!r) return json(403, { error: 'that code has expired or was already used' });
    return signedIn(req, url, r.token, b?.returnToken);
  }

  async function handle(req: Request, peer?: Peer): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    if (method === 'POST' && Object.hasOwn(OVERALL, path)) {
      // Another site must not sign this browser in to a cloud of its choosing (login CSRF), nor spend codes.
      if (crossSite(req, url)) return json(403, { error: 'cross_site' });
      const address = clientAddress(req, peer);
      if (attempts.blocked(path, address)) return json(429, { error: 'too_many_attempts' });
      const succeeded = attempts.attempt(path, address);
      const res = await signIn(req, url);
      if (res.status === 200 && path !== LOGIN_OPTIONS) succeeded();
      return res;
    }

    // Anonymous usage numbers (BOO-243): before anything looks at who is signed in, since a report must
    // never be tied to an account.
    if (path === '/usage' || path.startsWith('/usage/')) return usage ? usage.handle(req, path, clientAddress(req, peer)) : new Response(null, { status: 404 });

    // Feedback (BOO-353), the same way: nobody is looked up.
    if (path === '/feedback' || path.startsWith('/feedback/')) return feedback ? feedback.handle(req, path, clientAddress(req, peer)) : new Response(null, { status: 404 });

    if (path !== '/api' && !path.startsWith('/api/')) return serveStatic(req, path);

    // A daily call from outside (BOO-219): Fly stops the machine when idle, so a cloud whose Mac is
    // away would never run backup's daily job. No sign-in: it only runs the job when it's due anyway,
    // and says nothing beyond whether it ran. The answer waits for the job, keeping the machine up.
    if (path === WAKE && method === 'POST') return json(200, { ran: await housekeepingIfDue() });

    const auth = tokenOf(req);
    const device = auth ? store.authenticate(auth.token, now()) : null;
    if (!device) return json(401, { error: 'signed_out' });
    if (auth!.byCookie && method !== 'GET' && method !== 'HEAD' && crossSite(req, url)) return json(403, { error: 'cross_site' });
    if (device.kind === 'desktop' && store.isDetached(device.id)) {
      const allowed = path.startsWith('/api/cloud/v1/')
        ? DETACHED_MAY.has(`${method} ${path.slice('/api/cloud/v1'.length)}`)
        : method === 'GET' || method === 'HEAD';
      if (!allowed) return json(409, { error: 'detached', message: 'Confirm this is your Mac now first.' });
    }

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
    const isDiscogs = DISCOGS_PATHS.test(path);
    if (isDiscogs && !discogs) return json(409, { error: 'needs_mac', message: "Discogs isn't set up on Booth Cloud yet." });

    const db = library.db();
    if (!db) return json(503, { error: 'waiting_for_mac', message: 'Waiting for your Mac to send the library.' });

    if (isDiscogs) {
      const b = method === 'GET' || method === 'HEAD' ? undefined : await readJson(req);
      if (b === TOO_LARGE) return tooLarge();
      const answer = await discogs!.route(method, path, url, db, b);
      if (!answer) return json(404, { message: 'Not found' });
      // Discogs agreed: log it from this device, so the Mac's next pull runs a Discogs sync.
      // Discogs has already changed, so the phone still hears success if logging fails; the Mac's scheduled sync catches up.
      if (answer.change) {
        try {
          for (const r of library.applyAsPerson([answer.change], device, now())) {
            if (r.id !== null) notify('edit', r.id, device.id);
            else console.warn(`[cloud] a Discogs ${answer.change.change} was not logged: ${r.status}${r.reason ? ` (${r.reason})` : ''}`);
          }
        } catch (e) {
          console.error(`[cloud] a Discogs ${answer.change.change} was not logged: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return json(answer.result.status, answer.result.body, answer.result.headers);
    }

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
    for (const r of results) if (r.id !== null) notify('edit', r.id, device.id);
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
    if (path === '/api/sources') return readSources(db);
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
        // The asking device's own id, to recognise its own edits on the event stream.
        deviceId: device.id,
      });
    }
    if (path === '/events' && method === 'GET') return eventStream(req, device, peer);
    if ((path === '/passkey/register/options' || path === '/passkey/register/verify') && method === 'POST') return passkeyRegister(req, url, device);
    const backupAnswer = await backup(req, path, device);
    if (backupAnswer) return backupAnswer;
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
      for (const r of results) if (r.id !== null) notify('edit', r.id, device.id);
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

  /** Each HTML file's policy, hashed once per version of the file; index.html is read at startup. */
  const policies = new Map<string, { mtimeMs: number; csp: string }>();
  const basePolicy = contentSecurityPolicy([]);
  function policyFor(file: string): string {
    if (!file.endsWith('.html')) return basePolicy;
    try {
      const mtimeMs = statSync(file).mtimeMs;
      const known = policies.get(file);
      if (known?.mtimeMs === mtimeMs) return known.csp;
      const csp = contentSecurityPolicy(inlineScriptHashes(readFileSync(file, 'utf8')));
      policies.set(file, { mtimeMs, csp });
      return csp;
    } catch {
      return basePolicy;
    }
  }
  if (opts.publicDir) policyFor(join(resolve(opts.publicDir), 'index.html'));

  function serveStatic(req: Request, path: string): Response {
    const { res, file } = staticFile(req, path);
    res.headers.set('content-security-policy', file ? policyFor(file) : basePolicy);
    res.headers.set('x-content-type-options', 'nosniff');
    res.headers.set('referrer-policy', 'same-origin');
    return res;
  }

  /** The response, and which file it serves (for that file's policy). */
  function staticFile(req: Request, path: string): { res: Response; file?: string } {
    if (req.method !== 'GET' && req.method !== 'HEAD') return { res: new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } }) };
    if (!opts.publicDir) return { res: new Response('Not found', { status: 404 }) };
    const root = resolve(opts.publicDir);
    let rel: string;
    try { rel = decodeURIComponent(path); } catch { return { res: new Response('Bad path', { status: 400 }) }; }
    if (rel.includes('..') || rel.includes('\0')) return { res: new Response('Bad path', { status: 400 }) };
    const file = resolve(root, `.${rel.endsWith('/') ? `${rel}index.html` : rel}`);
    if (file !== root && !file.startsWith(root + sep)) return { res: new Response('Bad path', { status: 400 }) };
    const found = existsSync(file) && statSync(file).isFile();
    // A missing asset is a 404, not the index page: after a deploy an old page asking for its old
    // chunks must fail cleanly rather than be handed HTML to run as a script.
    if (!found && (rel.startsWith(IMMUTABLE) || /\.[^/]+$/.test(rel))) return { res: new Response('Not found', { status: 404 }) };
    const served = found ? file : join(root, 'index.html');
    if (!existsSync(served)) return { res: new Response('Not found', { status: 404 }) };
    const res = new Response(Bun.file(served));
    // HTML always revalidates, so a deploy is picked up at once; hashed build output never changes.
    if (served.endsWith('.html')) res.headers.set('cache-control', 'no-cache');
    else if (rel.startsWith(IMMUTABLE)) res.headers.set('cache-control', 'public, max-age=31536000, immutable');
    return { res, file: served };
  }

  /**
   * Cloud backup's daily job. Fly stops the machine when idle, so a 24-hour timer would rarely
   * fire: instead the last run is kept in cloud.db and checked a minute after start, then hourly.
   */
  const runHousekeeping = (at = now()) => housekeeping({ store, storage: opts.storage!, now: at });
  /** The run in progress, so the hourly check and a wake call never start a second one. */
  let housekeepingRun: Promise<unknown> | null = null;
  /** Runs the daily job if it's due; resolves when it has finished, whether it ran and how it went. */
  const housekeepingIfDue = async (): Promise<boolean> => {
    if (!opts.storage) return false;
    if (housekeepingRun) { await housekeepingRun; return false; }
    if (!housekeepingDue(store.lastHousekeeping(), now())) return false;
    housekeepingRun = runHousekeeping()
      .then((r) => console.log(`[cloud] backup housekeeping: ${r.deleted} deleted, ${r.aborted} uploads aborted, ${r.listsDropped} lists dropped`))
      .catch((e) => console.error(`[cloud] backup housekeeping failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { housekeepingRun = null; });
    await housekeepingRun;
    return true;
  };
  const timers: ReturnType<typeof setTimeout>[] = [];
  if (opts.storage) {
    const check = () => { void housekeepingIfDue(); };
    const first = setTimeout(() => {
      check();
      const hourly = setInterval(check, 3_600_000);
      hourly.unref?.();
      timers.push(hourly);
    }, 60_000);
    first.unref?.();
    timers.push(first);
  }

  // Served over https (Fly's edge, or an https origin pinned): browsers should never try plain http.
  const hsts = !!opts.behindFly || !!opts.origin?.startsWith('https:');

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
      if (hsts) res.headers.set('strict-transport-security', 'max-age=31536000');
      return res;
    },
    events,
    /** Event streams open now, across devices. */
    openStreams: () => [...streams.values()].reduce((n, set) => n + set.size, 0),
    /** Run cloud backup's daily job now (tests pass the time); needs storage. */
    async backupHousekeeping(at?: Date) {
      if (!opts.storage) throw new Error('no backup storage');
      return runHousekeeping(at ?? now());
    },
    /** Whether the daily job would run at `at`. */
    housekeepingDue: (at?: Date) => housekeepingDue(store.lastHousekeeping(), at ?? now()),
    close() {
      for (const t of timers) clearTimeout(t);
      for (const set of [...streams.values()]) for (const stop of [...set]) stop();
      library.close();
      store.close();
      usage?.close();
    },
  };
}

if (import.meta.main) {
  const behindFly = process.env.BOOTH_CLOUD_BEHIND_FLY === '1';
  // Deployed, passkeys are bound to the pinned origin and the cross-site check compares against
  // it; without one each request's own origin would be trusted, which only suits development.
  if (behindFly && !process.env.BOOTH_CLOUD_ORIGIN) {
    console.error('[cloud] refusing to start: BOOTH_CLOUD_ORIGIN is not set. Behind Fly it must be the public address, e.g. `fly secrets set BOOTH_CLOUD_ORIGIN=https://<app>.fly.dev` (see cloud/DEPLOY.md).');
    process.exit(1);
  }
  const dataDir = process.env.BOOTH_CLOUD_DATA ?? join(process.cwd(), 'cloud-data');
  let storageCfg: ReturnType<typeof storageConfigFromEnv>;
  try {
    storageCfg = storageConfigFromEnv(process.env);
  } catch (e) {
    console.error(`[cloud] refusing to start: ${e instanceof Error ? e.message : String(e)} (see cloud/DEPLOY.md).`);
    process.exit(1);
  }
  if (!storageCfg) console.log('[cloud] no backup storage configured (BOOTH_CLOUD_B2_*): cloud backup is off');
  else console.log(`[cloud] backup storage: ${storageCfg.prefix ? `folder ${storageCfg.prefix} of the bucket` : 'the whole bucket'}`);
  const usageToken = process.env.BOOTH_CLOUD_USAGE_TOKEN || undefined;
  console.log(`[cloud] usage numbers: ${usageToken ? 'taking reports' : 'off (no BOOTH_CLOUD_USAGE_TOKEN)'}`);
  const linearConfig = linearConfigFromEnv(process.env) ?? undefined;
  console.log(`[cloud] feedback: ${linearConfig ? 'opening tickets' : 'off (needs BOOTH_CLOUD_LINEAR_KEY, _TEAM and _LABEL)'}`);
  const cloud = createCloud({
    dataDir,
    migrationsDir: join(import.meta.dir, '..', 'src', 'lib', 'server', 'db', 'migrations'),
    setupSecret: process.env.BOOTH_CLOUD_SETUP_SECRET || undefined,
    publicDir: process.env.BOOTH_CLOUD_PUBLIC ?? join(import.meta.dir, 'public'),
    behindFly,
    origin: process.env.BOOTH_CLOUD_ORIGIN || undefined,
    discogsToken: process.env.BOOTH_CLOUD_DISCOGS_TOKEN || undefined,
    storage: storageCfg ? createStorage(storageCfg) : undefined,
    usageToken,
    linear: linearConfig,
  });
  const port = Number(process.env.PORT ?? 8787);
  // Bun's own cap must sit above the snapshot cap, or big uploads are cut off before ours applies.
  Bun.serve({ port, fetch: (req, server) => cloud.fetch(req, server), idleTimeout: 60, maxRequestBodySize: LIMITS.snapshot + MiB });
  console.log(`[cloud] listening on :${port}, data in ${dataDir}`);
}
