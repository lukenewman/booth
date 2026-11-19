/**
 * Passkeys on Booth Cloud, driven by a software authenticator that goes through
 * the real verification paths: a P-256 key from WebCrypto, a 'none' attestation
 * object in hand-built CBOR, and DER-encoded ES256 signatures over
 * authenticatorData || sha256(clientDataJSON) with a counting sign counter.
 * Load-bearing:
 *  - a signed-in phone registers a passkey (rp "Booth", rpID from the origin,
 *    user = the device id, resident key required); a second one excludes the first;
 *  - signing in with it mints a new token for that device as the HttpOnly cookie
 *    (in the body only with returnToken: true), and the old token stays valid;
 *  - a replayed assertion, a stale counter, a wrong origin or RP ID, a reused or
 *    expired challenge, and a passkey of a revoked device are all refused;
 *  - the sign-in routes are rate limited and refuse cross-site requests;
 *  - BOOTH_CLOUD_ORIGIN pins the origin; without it x-forwarded-proto counts only behind Fly;
 *  - the challenge map is bounded; nothing logs challenges or tokens.
 *
 * Run: bun verify scripts/verify-cloud-passkeys.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { challengeStore, createCloud } from '../cloud/server';
import { openStore } from '../cloud/store';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

// Everything the server prints, to check no secret was among it.
const printed: string[] = [];
for (const k of ['log', 'error', 'warn', 'info', 'debug'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => { printed.push(args.map(String).join(' ')); orig(...args); };
}
const secrets: string[] = [];
/** Runs a request that should be refused and checks it logged exactly `line` (a fixed reason). */
async function refusedWith(line: string, what: string, run: () => Promise<{ status: number }>) {
  const mark = printed.length;
  const res = await run();
  assert(res.status === 403, `${what}: ${res.status}`);
  const fresh = printed.slice(mark);
  assert(fresh.includes(`[cloud] ${line}`), `${what} logs "${line}": ${JSON.stringify(fresh)}`);
}

// ---- A software authenticator -------------------------------------------------

const b64u = (b: Uint8Array | ArrayBuffer) => Buffer.from(b instanceof ArrayBuffer ? new Uint8Array(b) : b).toString('base64url');
const utf8 = (s: string) => new TextEncoder().encode(s);
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const u32 = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;
function cborHead(major: number, n: number): Uint8Array {
  if (n < 24) return new Uint8Array([(major << 5) | n]);
  if (n < 256) return new Uint8Array([(major << 5) | 24, n]);
  if (n < 65536) return new Uint8Array([(major << 5) | 25, n >> 8, n & 255]);
  return concat(new Uint8Array([(major << 5) | 26]), u32(n));
}
function cbor(v: Cbor): Uint8Array {
  if (typeof v === 'number') return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
  if (typeof v === 'string') { const b = utf8(v); return concat(cborHead(3, b.length), b); }
  if (v instanceof Uint8Array) return concat(cborHead(2, v.length), v);
  return concat(cborHead(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)]));
}

/** WebCrypto signs ECDSA as r||s; WebAuthn carries it as a DER SEQUENCE of two INTEGERs. */
function derSignature(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if (v[0] & 0x80) v = concat(new Uint8Array([0]), v);
    return concat(new Uint8Array([0x02, v.length]), v);
  };
  const body = concat(int(raw.slice(0, 32)), int(raw.slice(32)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

/** `credId` borrows another authenticator's credential id (a forger with its own key); `zero` never counts, like iCloud Keychain. */
async function makeAuthenticator(o: { credId?: Uint8Array; userHandle?: string; zero?: boolean } = {}) {
  const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const cose = cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, raw.slice(1, 33)], [-3, raw.slice(33, 65)]]));
  const credId = o.credId ?? crypto.getRandomValues(new Uint8Array(32));
  let counter = 0;
  let userHandle = o.userHandle ?? '';
  const zeroCounts = !!o.zero;
  const clientData = (type: string, challenge: string, origin: string) => utf8(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id: b64u(credId),
    credId,
    get userHandle() { return userHandle; },
    get counter() { return counter; },
    set counter(n: number) { counter = n; },
    /** navigator.credentials.create(), as the browser would serialise it. */
    async create(options: any, o: { origin: string; rpId?: string }) {
      userHandle = options.user.id;
      const authData = concat(
        await sha256(utf8(o.rpId ?? options.rp.id)), new Uint8Array([0x45]) /* UP | UV | AT */, u32(counter),
        new Uint8Array(16), new Uint8Array([0, credId.length]), credId, cose,
      );
      const attestationObject = cbor(new Map<Cbor, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return {
        id: b64u(credId), rawId: b64u(credId), type: 'public-key',
        response: { clientDataJSON: b64u(clientData('webauthn.create', options.challenge, o.origin)), attestationObject: b64u(attestationObject), transports: ['internal'] },
        clientExtensionResults: {}, authenticatorAttachment: 'platform',
      };
    },
    /** navigator.credentials.get(); bumps the counter unless told to replay it. */
    async get(options: any, o: { origin: string; rpId?: string; keepCounter?: boolean }) {
      if (!o.keepCounter && !zeroCounts) counter++;
      const authData = concat(await sha256(utf8(o.rpId ?? options.rpId)), new Uint8Array([0x05]) /* UP | UV */, u32(counter));
      const cd = clientData('webauthn.get', options.challenge, o.origin);
      const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, concat(authData, await sha256(cd))));
      return {
        id: b64u(credId), rawId: b64u(credId), type: 'public-key',
        response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(derSignature(sig)), userHandle },
        clientExtensionResults: {}, authenticatorAttachment: 'platform',
      };
    },
  };
}

// ---- The cloud ------------------------------------------------------------------

const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
let clock = Date.parse('2026-11-19T12:00:00Z');
const tick = (ms: number) => { clock += ms; };
type Cloud = ReturnType<typeof createCloud>;
type Peer = Parameters<Cloud['fetch']>[1];
let nextAddress = 1;
/** Each call comes from its own address unless one is named, so the rate limits only bite where tested. */
const from = (address: string): Peer => ({ requestIP: () => ({ address }) });
async function callOn(c: Cloud, base: string, method: string, path: string, opts: { token?: string; json?: unknown; headers?: Record<string, string>; peer?: Peer } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await c.fetch(new Request(base + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined }), opts.peer ?? from(`10.0.0.${nextAddress++ % 250}`));
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data, headers: res.headers };
}

async function setUp(o: Partial<Parameters<typeof createCloud>[0]> = {}, base = 'http://cloud.test') {
  const cloud = createCloud({ dataDir: mkdtempSync(join(tmpdir(), 'booth-cloud-passkey-')), migrationsDir, setupSecret: SECRET, now: () => new Date(clock), ...o });
  const call = (method: string, path: string, opts: Parameters<typeof callOn>[4] = {}) => callOn(cloud, base, method, path, opts);
  const desktop = (await call('POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } })).data.token as string;
  const pairPhone = async (name: string) => {
    const code = (await call('POST', '/api/cloud/v1/pair', { token: desktop })).data.code;
    const token = (await call('POST', '/api/cloud/v1/pair/claim', { json: { code, deviceName: name, returnToken: true } })).data.token as string;
    const id = (await call('GET', '/api/cloud/v1/status', { token })).data.deviceId as string;
    secrets.push(code, token);
    return { token, id };
  };
  secrets.push(desktop);
  return { cloud, call, desktop, pairPhone };
}

const ORIGIN = 'http://cloud.test';
const { cloud, call, desktop, pairPhone } = await setUp();
const phone = await pairPhone('iPhone');
const auth = await makeAuthenticator();

async function register(p: { token: string }, a: Awaited<ReturnType<typeof makeAuthenticator>>, o: { origin?: string; rpId?: string } = {}) {
  const options = await call('POST', '/api/cloud/v1/passkey/register/options', { token: p.token });
  assert(options.status === 200, `register options: ${options.status} ${JSON.stringify(options.data)}`);
  secrets.push(options.data.challenge);
  const credential = await a.create(options.data, { origin: o.origin ?? ORIGIN, rpId: o.rpId });
  return { options: options.data, credential, verify: () => call('POST', '/api/cloud/v1/passkey/register/verify', { token: p.token, json: { credential } }) };
}
async function login(a: Awaited<ReturnType<typeof makeAuthenticator>>, o: { origin?: string; rpId?: string; keepCounter?: boolean; returnToken?: boolean; peer?: Peer; headers?: Record<string, string> } = {}) {
  const options = await call('POST', '/api/cloud/v1/passkey/login/options', { json: {}, peer: o.peer, headers: o.headers });
  assert(options.status === 200, `login options: ${options.status} ${JSON.stringify(options.data)}`);
  secrets.push(options.data.options.challenge);
  const credential = await a.get(options.data.options, { origin: o.origin ?? ORIGIN, rpId: o.rpId, keepCounter: o.keepCounter });
  const body = { challengeId: options.data.challengeId, credential, ...(o.returnToken ? { returnToken: true } : {}) };
  return { options: options.data, credential, body, verify: (b = body) => call('POST', '/api/cloud/v1/passkey/login/verify', { json: b, peer: o.peer, headers: o.headers }) };
}

// Registration needs a signed-in phone.
assert((await call('POST', '/api/cloud/v1/passkey/register/options')).status === 401, 'register options need a sign-in');
assert((await call('POST', '/api/cloud/v1/passkey/register/verify', { json: {} })).status === 401, 'register verify needs a sign-in');
assert((await call('POST', '/api/cloud/v1/passkey/register/options', { token: desktop })).status === 403, 'the Mac does not register passkeys');

// Wrong origin, wrong RP ID: refused, and the challenge is spent either way.
const badOrigin = await register(phone, auth, { origin: 'http://evil.test' });
const badOriginRes = await badOrigin.verify();
assert(badOriginRes.status === 403, `a registration from another origin is refused: ${badOriginRes.status}`);
await refusedWith('passkey registration refused: no or expired challenge', 'a spent registration challenge is refused', async () => call('POST', '/api/cloud/v1/passkey/register/verify', { token: phone.token, json: { credential: await (await makeAuthenticator()).create(badOrigin.options, { origin: ORIGIN }) } }));
assert((await (await register(phone, auth, { rpId: 'evil.test' })).verify()).status === 403, 'a registration for another RP ID is refused');

// An expired registration challenge.
const late = await register(phone, auth);
tick(5 * 60_000 + 1000);
await refusedWith('passkey registration refused: no or expired challenge', 'an expired registration challenge is refused', () => late.verify());

// The real thing.
const reg = await register(phone, auth);
assert(reg.options.rp.name === 'Booth' && reg.options.rp.id === 'cloud.test', `rp: ${JSON.stringify(reg.options.rp)}`);
assert(reg.options.user.id === b64u(utf8(phone.id)), `user is the device id: ${JSON.stringify(reg.options.user)}`);
assert(reg.options.authenticatorSelection.residentKey === 'required' && reg.options.authenticatorSelection.userVerification === 'preferred', `selection: ${JSON.stringify(reg.options.authenticatorSelection)}`);
assert(reg.options.excludeCredentials.length === 0, 'no passkeys to exclude yet');
const registered = await reg.verify();
assert(registered.status === 200 && registered.data.ok === true, `registration verifies: ${registered.status} ${JSON.stringify(registered.data)}`);
assert((await reg.verify()).status === 403, 'a registration challenge is single use');
const again = await call('POST', '/api/cloud/v1/passkey/register/options', { token: phone.token });
assert(again.data.excludeCredentials.length === 1 && again.data.excludeCredentials[0].id === auth.id, `the existing passkey is excluded: ${JSON.stringify(again.data.excludeCredentials)}`);
// Another phone can't use this phone's pending challenge.
const other = await pairPhone('iPad');
const otherAttempt = await (await makeAuthenticator()).create(again.data, { origin: ORIGIN });
assert((await call('POST', '/api/cloud/v1/passkey/register/verify', { token: other.token, json: { credential: otherAttempt } })).status === 403, 'a challenge belongs to the device that asked for it');

// Sign in: the cookie, a new token for the same device, and the old token still works.
const first = await login(auth);
assert(first.options.options.rpId === 'cloud.test' && Array.isArray(first.options.options.allowCredentials) && first.options.options.allowCredentials.length === 0, `discoverable login options: ${JSON.stringify(first.options.options)}`);
assert(typeof first.options.challengeId === 'string' && first.options.challengeId.length >= 20, 'a random challenge id');
const signedIn = await first.verify();
const cookie = signedIn.headers.get('set-cookie') ?? '';
assert(signedIn.status === 200 && JSON.stringify(signedIn.data) === '{"ok":true}', `login verifies: ${signedIn.status} ${JSON.stringify(signedIn.data)}`);
assert(cookie.includes('booth_token=') && cookie.includes('HttpOnly') && cookie.includes('SameSite=Lax') && cookie.includes('Path=/') && !cookie.includes('Secure'), `login sets the cookie: ${cookie}`);
const cookieToken = decodeURIComponent(cookie.match(/booth_token=([^;]+)/)![1]);
secrets.push(cookieToken);
assert(cookieToken !== phone.token, 'login mints a new token');
const asCookie = await call('GET', '/api/cloud/v1/status', { headers: { cookie: `booth_token=${encodeURIComponent(cookieToken)}` } });
assert(asCookie.status === 200 && asCookie.data.deviceId === phone.id, 'the new token signs in as the same device');
assert((await call('GET', '/api/cloud/v1/status', { token: phone.token })).status === 200, 'the old token stays valid');
assert((await cloud.fetch(new Request(`${ORIGIN}/api/cloud/v1/devices`, { headers: { authorization: `Bearer ${desktop}` } }))).status === 200, 'desktop still fine');

// Replays: the same assertion again (its challenge is spent), and a fresh challenge with a stale counter.
await refusedWith('passkey sign-in refused: no or expired challenge', 'a replayed assertion is refused', () => first.verify());
const stale = await login(auth, { keepCounter: true });
assert((await stale.verify()).status === 403, `a stale sign counter is refused (counter ${auth.counter})`);
const withToken = await login(auth, { returnToken: true });
const tokenRes = await withToken.verify();
assert(tokenRes.status === 200 && typeof tokenRes.data.token === 'string' && tokenRes.headers.get('set-cookie')?.includes('booth_token='), 'returnToken: true puts the token in the body too');
secrets.push(tokenRes.data.token);

// Wrong origin, wrong RP ID, unknown credential, expired challenge, nonsense.
assert((await (await login(auth, { origin: 'http://evil.test' })).verify()).status === 403, 'an assertion from another origin is refused');
assert((await (await login(auth, { rpId: 'evil.test' })).verify()).status === 403, 'an assertion for another RP ID is refused');
const stranger = await makeAuthenticator();
secrets.push(stranger.id);
await refusedWith('passkey sign-in refused: unknown or revoked passkey', 'an unknown passkey is refused', async () => (await login(stranger)).verify());
const expiring = await login(auth);
tick(5 * 60_000 + 1000);
await refusedWith('passkey sign-in refused: no or expired challenge', 'an expired login challenge is refused', () => expiring.verify());
const garbage = await login(auth);
const mangled = { ...garbage.body, credential: { ...garbage.credential, response: { ...garbage.credential.response, clientDataJSON: 'not-json', signature: '!!' } } };
const mangledRes = await garbage.verify(mangled);
assert(mangledRes.status === 403, `a mangled assertion is refused, not a 500: ${mangledRes.status}`);
await refusedWith('passkey sign-in refused: no or expired challenge', 'no credential is refused', () => call('POST', '/api/cloud/v1/passkey/login/verify', { json: { challengeId: 'nope', credential: null } }));
const noCredential = await login(auth);
await refusedWith('passkey sign-in refused: no credential', 'a live challenge with no credential is refused', () => noCredential.verify({ ...noCredential.body, credential: null }));
assert((await call('POST', '/api/cloud/v1/passkey/login/verify', { json: null })).status === 403, 'no body is refused');
// A passkey that says it belongs to another device.
const lying = await login(auth);
lying.credential.response.userHandle = b64u(utf8(other.id));
await refusedWith('passkey sign-in refused: user handle mismatch', 'a user handle that is not the passkey device is refused', () => lying.verify());
const ok = await login(auth);
assert((await ok.verify()).status === 200, 'still signs in after all that');
// The right credential id, client data and authenticator data, but signed by another key.
const forger = await makeAuthenticator({ credId: auth.credId, userHandle: auth.userHandle });
forger.counter = auth.counter + 5;
assert((await (await login(forger)).verify()).status === 403, 'an assertion signed by another key is refused');
assert(printed.some((l) => l === '[cloud] passkey sign-in refused: verification failed'), 'a refused sign-in is logged with a fixed reason');
assert(printed.some((l) => l === '[cloud] passkey registration refused: verification failed'), 'a refused registration is logged with a fixed reason');
// An authenticator that never counts (always 0) signs in again and again.
const zero = await makeAuthenticator({ zero: true });
assert((await (await register(other, zero)).verify()).status === 200, 'an always-zero authenticator registers');
for (let i = 0; i < 2; i++) assert((await (await login(zero)).verify()).status === 200 && zero.counter === 0, `an always-zero authenticator signs in (${i})`);

// Cross-site sign-ins are refused before any work.
for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'http://evil.test' }]) {
  assert((await call('POST', '/api/cloud/v1/passkey/login/options', { json: {}, headers })).status === 403, `cross-site login options refused ${JSON.stringify(headers)}`);
  const good = await login(auth);
  const forged = await call('POST', '/api/cloud/v1/passkey/login/verify', { json: good.body, headers });
  assert(forged.status === 403 && forged.data.error === 'cross_site' && !forged.headers.get('set-cookie'), `cross-site login verify refused ${JSON.stringify(headers)}`);
}
const sameOrigin = await login(auth, { headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' } });
assert((await sameOrigin.verify()).status === 200, 'a same-origin login works');

// Cookie-signed registration from another site is refused.
assert((await call('POST', '/api/cloud/v1/passkey/register/options', { headers: { cookie: `booth_token=${encodeURIComponent(cookieToken)}`, 'sec-fetch-site': 'cross-site' } })).status === 403, 'cross-site cookie registration refused');

// Rate limits: failed verifies, and every options call, count per address.
tick(61_000);
const attacker = from('198.51.100.7');
for (let i = 0; i < 10; i++) {
  assert((await call('POST', '/api/cloud/v1/passkey/login/verify', { json: { challengeId: 'x', credential: {} }, peer: attacker })).status === 403, `failed verify ${i}`);
}
assert((await call('POST', '/api/cloud/v1/passkey/login/verify', { json: { challengeId: 'x', credential: {} }, peer: attacker })).status === 429, 'failed verifies are rate limited');
const asker = from('198.51.100.8');
for (let i = 0; i < 10; i++) assert((await call('POST', '/api/cloud/v1/passkey/login/options', { json: {}, peer: asker })).status === 200, `options ${i}`);
assert((await call('POST', '/api/cloud/v1/passkey/login/options', { json: {}, peer: asker })).status === 429, 'login options are rate limited');
// A good sign-in from an address is taken back from its count.
const regular = from('198.51.100.9');
for (let i = 0; i < 4; i++) assert((await (await login(auth, { peer: regular })).verify()).status === 200, `regular sign-in ${i}`);

// Revoking the device revokes its passkeys.
assert((await call('DELETE', `/api/cloud/v1/devices/${phone.id}`, { token: desktop })).status === 200, 'revoke the phone');
await refusedWith('passkey sign-in refused: unknown or revoked passkey', 'a revoked device\'s passkey cannot sign in', async () => (await login(auth)).verify());
cloud.close();

// The store on its own.
{
  const s = openStore(join(mkdtempSync(join(tmpdir(), 'booth-cloud-passkey-store-')), 'cloud.db'));
  s.setup(SECRET, SECRET, 'Mac');
  const code = s.createPairingCode().code;
  const p = s.claimPairingCode(code, 'Phone')!;
  s.addPasskey(p.device.id, { id: 'cred-1', publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] });
  const pk = s.passkeyById('cred-1')!;
  assert(pk.deviceId === p.device.id && pk.publicKey instanceof Uint8Array && pk.publicKey.length === 3 && pk.counter === 0 && pk.transports?.[0] === 'internal', `passkeyById: ${JSON.stringify(pk)}`);
  assert(s.updatePasskeyCounter('cred-1', 5) && s.passkeyById('cred-1')!.counter === 5, 'counter moves forward');
  assert(!s.updatePasskeyCounter('cred-1', 5) && !s.updatePasskeyCounter('cred-1', 4), 'counter never repeats or goes back');
  const minted = s.mintToken(p.device.id)!;
  assert(minted && s.authenticate(minted)?.id === p.device.id && s.authenticate(p.token)?.id === p.device.id, 'mintToken adds a token, the old one stays');
  assert(s.mintToken('no-such-device') === null, 'no token for an unknown device');
  s.revokeDevice(p.device.id);
  assert(s.passkeyById('cred-1') === null && s.mintToken(p.device.id) === null, 'a revoked device has no passkeys and gets no tokens');
  s.close();
}

// The challenge map is single use, expires, and stays bounded.
{
  let t = 0;
  const box = challengeStore({ max: 3, ttlMs: 1000, now: () => t });
  box.put('a', 'A'); box.put('b', 'B'); box.put('c', 'C'); box.put('d', 'D');
  assert(box.size() === 3 && box.take('a') === null && box.take('d') === 'D' && box.take('d') === null, 'oldest evicted, single use');
  t = 1001;
  assert(box.take('b') === null, 'expired');
  box.put('e', 'E');
  assert(box.size() === 1, 'expired entries are swept on insert');
}

// BOOTH_CLOUD_ORIGIN pins the RP ID and the expected origin.
{
  const BASE = 'https://booth.example';
  const pinned = await setUp({ origin: BASE }, BASE);
  const p = await pinned.pairPhone('Phone');
  const a = await makeAuthenticator();
  const opts = (await pinned.call('POST', '/api/cloud/v1/passkey/register/options', { token: p.token })).data;
  secrets.push(opts.challenge);
  assert(opts.rp.id === 'booth.example', `pinned rp id: ${opts.rp.id}`);
  assert((await pinned.call('POST', '/api/cloud/v1/passkey/register/verify', { token: p.token, json: { credential: await a.create(opts, { origin: BASE }) } })).status === 200, 'registers at the pinned origin');
  const lo = (await pinned.call('POST', '/api/cloud/v1/passkey/login/options', { json: {} })).data;
  secrets.push(lo.options.challenge);
  const wrong = await a.get(lo.options, { origin: 'http://booth.example' });
  assert((await pinned.call('POST', '/api/cloud/v1/passkey/login/verify', { json: { challengeId: lo.challengeId, credential: wrong } })).status === 403, 'http is not the pinned https origin');
  const lo2 = (await pinned.call('POST', '/api/cloud/v1/passkey/login/options', { json: {} })).data;
  secrets.push(lo2.options.challenge);
  const res = await pinned.call('POST', '/api/cloud/v1/passkey/login/verify', { json: { challengeId: lo2.challengeId, credential: await a.get(lo2.options, { origin: BASE }) } });
  assert(res.status === 200 && res.headers.get('set-cookie')?.includes('Secure'), 'signs in at the pinned origin, Secure cookie');
  secrets.push(decodeURIComponent(res.headers.get('set-cookie')!.match(/booth_token=([^;]+)/)![1]));
  // TLS ends at the proxy, so the request arrives as http: the page origin to compare is the pinned one.
  const behindProxy = (headers: Record<string, string>) => pinned.cloud.fetch(new Request('http://booth-internal:8080/api/cloud/v1/passkey/login/options', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' }), from('10.1.1.1'));
  const fromPage = await behindProxy({ origin: BASE, 'sec-fetch-site': 'same-origin' });
  assert(fromPage.status === 200, `the pinned origin passes the cross-site check behind the proxy: ${fromPage.status}`);
  secrets.push(((await fromPage.json()) as any).options.challenge);
  assert((await behindProxy({ origin: 'http://booth-internal:8080' })).status === 403, 'the request\'s own origin is not the pinned one');
  assert((await behindProxy({ origin: 'http://evil.test' })).status === 403, 'another origin is refused when pinned');
  pinned.cloud.close();
  let threw = false;
  try { createCloud({ dataDir: mkdtempSync(join(tmpdir(), 'booth-cloud-passkey-')), migrationsDir, origin: 'https://booth.example/path' }); } catch { threw = true; }
  assert(threw, 'an origin with a path refuses to start');
}

// Without it, x-forwarded-proto counts only behind Fly.
for (const behindFly of [false, true]) {
  const c = await setUp({ behindFly });
  const p = await c.pairPhone('Phone');
  const a = await makeAuthenticator();
  const xfp = { 'x-forwarded-proto': 'https' };
  const opts = (await c.call('POST', '/api/cloud/v1/passkey/register/options', { token: p.token, headers: xfp })).data;
  secrets.push(opts.challenge);
  const r = await c.call('POST', '/api/cloud/v1/passkey/register/verify', { token: p.token, headers: xfp, json: { credential: await a.create(opts, { origin: 'https://cloud.test' }) } });
  assert(r.status === (behindFly ? 200 : 403), `x-forwarded-proto ${behindFly ? 'counts' : 'does not count'} ${behindFly ? 'behind' : 'away from'} Fly: ${r.status}`);
  c.cloud.close();
}

// Nothing printed a challenge, a token or a credential id.
secrets.push(auth.id);
for (const s of secrets) assert(s && !printed.some((line) => line.includes(s)), 'a secret was printed');
console.log(`OK: passkeys register, sign in and refuse replays, wrong origins, spent challenges and revoked devices (${secrets.length} secrets kept out of ${printed.length} log lines)`);
process.exit(0);
