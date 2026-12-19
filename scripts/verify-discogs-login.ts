/**
 * Logging in with Discogs, against a fake Discogs. Load-bearing:
 *  - every request is signed the way Discogs asks, with a fresh nonce each time;
 *  - token answers are checked before anything can be saved from them;
 *  - one approval connects once, however often or late its page comes back, and a cancelled or
 *    replaced login saves nothing.
 *
 * Never touches the real Discogs: the global fetch is replaced with one that fails the run.
 *
 * Run: bun run verify scripts/verify-discogs-login.ts
 */
import { accessToken, authorizeUrl, oauthHeader, requestToken } from '../src/lib/server/sources/discogs/oauth';
import { callbackUrl, createDiscogsLogin } from '../src/lib/server/sources/discogs/login';
import type { Login } from '../src/lib/server/sources/discogs/oauth';
import { createDiscogsClient, DISCOGS_USER_AGENT, DiscogsError } from '../src/lib/server/sources/discogs/client';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
async function thrown(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  fail('expected a throw');
}

// Anything reaching for the real network fails the run.
globalThis.fetch = (async (input: unknown) => fail(`a real fetch to ${String(input)}`)) as unknown as typeof fetch;

// ---- The header -------------------------------------------------------------------------------
const C = { key: 'fake-key', secret: 'fake&secret' };
const h = oauthHeader(C, { login: { token: 'tok', secret: 'sec' }, now: 1_700_000_000_000, nonce: 'n1' });
assert(h === 'OAuth oauth_consumer_key="fake-key", oauth_nonce="n1", oauth_signature="fake%2526secret%26sec", oauth_signature_method="PLAINTEXT", oauth_timestamp="1700000000", oauth_version="1.0", oauth_token="tok"', h);
assert(oauthHeader(C, { nonce: 'n' }).includes('oauth_signature="fake%2526secret%26"'), 'no login: the signature ends in &');
assert(oauthHeader(C, { callback: 'http://localhost:4747/x' }).includes('oauth_callback="http%3A%2F%2Flocalhost%3A4747%2Fx"'), 'callback is encoded');
assert(oauthHeader(C, { verifier: "a!'()*b" }).includes('oauth_verifier="a%21%27%28%29%2Ab"'), 'the characters encodeURIComponent leaves are encoded too');
assert(oauthHeader(C) !== oauthHeader(C), 'a fresh nonce each time');

// ---- The token calls --------------------------------------------------------------------------
const pad = (s: string) => s.padEnd(20, 'x');
const T = { token: pad('REQ1'), secret: pad('SEC1') };
interface Seen { method: string; url: string; auth: string; ua: string | null; signal: boolean }
const seen: Seen[] = [];
const answering = (body: string, status = 200) => (async (input: string | URL | Request, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  seen.push({ method: init.method ?? 'GET', url: String(input), auth: headers.get('authorization') ?? '', ua: headers.get('user-agent'), signal: init.signal instanceof AbortSignal });
  return new Response(body, { status });
}) as typeof fetch;
const form = (token: string, secret: string) => `oauth_token=${token}&oauth_token_secret=${secret}&oauth_callback_confirmed=true`;

// The deadline itself, not only that there is a signal: 30 s.
const realTimeout = AbortSignal.timeout;
const deadlines: number[] = [];
AbortSignal.timeout = (ms: number) => { deadlines.push(ms); return realTimeout.call(AbortSignal, ms); };

assert(same(await requestToken(C, 'http://localhost:4747/cb', answering(form(T.token, T.secret))), T), 'the request token is read from the form answer');
const r1 = seen.at(-1)!;
assert(r1.method === 'GET' && r1.url === 'https://api.discogs.com/oauth/request_token', `request token: ${r1.method} ${r1.url}`);
assert(r1.auth.includes('oauth_callback="http%3A%2F%2Flocalhost%3A4747%2Fcb"') && !r1.auth.includes('oauth_token='), r1.auth);
assert(r1.ua === DISCOGS_USER_AGENT && r1.signal, 'user agent and deadline on the request token');

const A = { token: pad('ACC1'), secret: pad('ASEC1') };
assert(same(await accessToken(C, T, 'verif', answering(form(A.token, A.secret))), A), 'the access token is read from the form answer');
const r2 = seen.at(-1)!;
assert(r2.method === 'POST' && r2.url === 'https://api.discogs.com/oauth/access_token', `access token: ${r2.method} ${r2.url}`);
assert(r2.auth.includes('oauth_verifier="verif"') && r2.auth.includes(`oauth_token="${T.token}"`) && r2.auth.includes(`oauth_signature="fake%2526secret%26${T.secret}"`), r2.auth);
assert(r2.ua === DISCOGS_USER_AGENT && r2.signal, 'user agent and deadline on the access token');
assert(same(deadlines, [30_000, 30_000]), `a 30 s deadline on both: ${deadlines}`);
AbortSignal.timeout = realTimeout;

for (const call of [(f: typeof fetch) => requestToken(C, 'http://localhost/cb', f), (f: typeof fetch) => accessToken(C, T, 'v', f)]) {
  const e = await thrown(call(answering('Invalid consumer.', 401)));
  assert(e instanceof DiscogsError && e.status === 401, 'a 401 is a DiscogsError with its status');
  for (const bad of [
    '', `oauth_token=${T.token}`, `oauth_token_secret=${T.secret}`,
    form('short', T.secret), form(T.token, 'a'.repeat(101)),
    form(`${T.token}%0AX`, T.secret), form(T.token, `${T.secret}%3D`), form(`${T.token}+y`, T.secret),
  ]) await thrown(call(answering(bad)));
}
assert(authorizeUrl(T.token) === `https://www.discogs.com/oauth/authorize?oauth_token=${T.token}`, authorizeUrl(T.token));

// ---- The client asks for a header per request ---------------------------------------------------
let asked = 0;
const client = createDiscogsClient({ authorization: () => `fake ${++asked}`, fetch: answering('{}') });
await client.get('/a');
await client.get('/b');
assert(same(seen.slice(-2).map((s) => s.auth), ['fake 1', 'fake 2']), 'each request gets its own header');

// ---- The login engine --------------------------------------------------------------------------
type Step = 'request' | 'swap' | 'identity';
/** An engine on a fake Discogs that hands out REQ1, REQ2… and knows everyone as `tester`. */
function rig(o: { consumer?: boolean; saveThrows?: boolean } = {}) {
  let n = 0;
  const r = {
    calls: { request: 0, swap: 0, identity: 0 } as Record<Step, number>,
    opened: [] as string[],
    saved: [] as Login[],
    now: 1_700_000_000_000,
    /** Make one step fail: a status, or 'down' for no network. */
    broken: {} as Partial<Record<Step, number | 'down'>>,
    /** Hold a step open until the promise settles. */
    held: {} as Partial<Record<Step, Promise<void>>>,
    identityAuth: '',
  };
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    const step: Step = path === '/oauth/request_token' ? 'request' : path === '/oauth/access_token' ? 'swap' : path === '/oauth/identity' ? 'identity' : fail(`unexpected ${path}`);
    r.calls[step]++;
    const answer = step === 'request' ? form(pad(`REQ${++n}`), pad(`SEC${n}`)) : step === 'swap' ? form(A.token, A.secret) : JSON.stringify({ username: 'tester' });
    if (step === 'identity') r.identityAuth = new Headers(init.headers).get('authorization') ?? '';
    await r.held[step];
    const b = r.broken[step];
    if (b === 'down') throw new TypeError('fetch failed');
    if (b) return new Response('no', { status: b });
    return new Response(answer);
  }) as typeof fetch;
  const login = createDiscogsLogin({
    consumer: () => (o.consumer === false ? null : C),
    fetch: f,
    open: (u) => { r.opened.push(u); },
    save: (l) => { if (o.saveThrows) throw new Error('disk full'); r.saved.push(l); },
    now: () => r.now,
  });
  return Object.assign(r, { login });
}
const CB = 'http://localhost:4747/api/setup/discogs/callback';
const back = (n: number, verifier: string | null = 'v') => new URLSearchParams({ oauth_token: pad(`REQ${n}`), ...(verifier ? { oauth_verifier: verifier } : {}) });
const denied = (n: number) => new URLSearchParams({ denied: pad(`REQ${n}`) });
const state = (r: ReturnType<typeof rig>) => r.login.status().state;
const eq = (a: unknown, b: unknown, msg: string) => assert(same(a, b), `${msg}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);

{ // The whole way through.
  const r = rig();
  eq(r.login.status(), { state: 'idle' }, 'nothing started');
  const waiting = { state: 'waiting', authorizeUrl: authorizeUrl(pad('REQ1')) };
  eq(await r.login.start(CB), waiting, 'start waits');
  eq(r.login.status(), waiting, 'and says so');
  eq(r.opened, [waiting.authorizeUrl], 'the browser opens once, at the approval page');
  eq(await r.login.finish(back(1)), 'connected', 'approved');
  eq(r.saved, [A], 'saved once');
  assert(r.identityAuth.includes(`oauth_token="${A.token}"`), 'the username is asked for with the new login');
  eq(r.login.status(), { state: 'connected', username: 'tester' }, 'connected as');
  eq(await r.login.finish(back(1)), 'connected', 'the same page reloaded');
  eq([r.saved.length, r.calls.swap], [1, 1], 'a reload changes nothing');
  // A new login under way doesn't make the old tab's reload wrong, or the other way round.
  await r.login.start(CB);
  eq(await r.login.finish(back(1)), 'connected', 'the old tab again, with a new login waiting');
  eq([state(r), r.saved.length], ['waiting', 1], 'and the new login still waits');
  r.login.cancel();
  eq(await r.login.finish(back(1)), 'stale', 'after Disconnect the old tab no longer claims to be connected');
}
{ // Two returns at once.
  const r = rig();
  await r.login.start(CB);
  eq(await Promise.all([r.login.finish(back(1)), r.login.finish(back(1))]), ['connected', 'connected'], 'two at once');
  eq([r.saved.length, r.calls.swap], [1, 1], 'one swap, one save');
}
{ // Log in pressed again.
  const r = rig();
  await r.login.start(CB);
  await r.login.start(CB);
  eq(await r.login.finish(back(1)), 'stale', 'the first tab is out of date');
  eq(r.login.status(), { state: 'waiting', authorizeUrl: authorizeUrl(pad('REQ2')) }, 'the second still waits');
  eq(await r.login.finish(back(2)), 'connected', 'and connects');
}
{ // Pressed again while the first press is still asking Discogs: only the newer one opens.
  const r = rig();
  let release!: () => void;
  r.held.request = new Promise((res) => (release = res));
  const first = r.login.start(CB);
  const second = r.login.start(CB);
  release();
  await Promise.all([first, second]);
  eq(r.opened, [authorizeUrl(pad('REQ2'))], 'one approval page');
  // The same, but cancelled.
  r.held.request = new Promise((res) => (release = res));
  const third = r.login.start(CB);
  r.login.cancel();
  release();
  eq(await third, { state: 'idle' }, 'cancelled before the page opened');
  eq(r.opened.length, 1, 'and it never opens');
}
{ // Cancelled.
  const r = rig();
  await r.login.start(CB);
  r.login.cancel();
  eq(state(r), 'idle', 'cancelled');
  eq(await r.login.finish(back(1)), 'stale', 'approved anyway');
  eq([r.saved.length, r.calls.swap], [0, 0], 'nothing swapped or saved');
}
for (const step of ['swap', 'identity'] as const) { // Cancelled, or replaced, partway through the swap.
  for (const how of ['cancel', 'replace'] as const) {
    const r = rig();
    await r.login.start(CB);
    let release!: () => void;
    r.held[step] = new Promise((res) => (release = res));
    const finishing = r.login.finish(back(1));
    await Bun.sleep(1);
    eq(r.calls[step], 1, `held at the ${step}`);
    if (how === 'cancel') r.login.cancel(); else await r.login.start(CB);
    release();
    eq(await finishing, 'stale', `${how} during the ${step}`);
    eq([r.saved.length, state(r)], [0, how === 'cancel' ? 'idle' : 'waiting'], `${how} during the ${step} saves nothing`);
  }
}
{ // Refused.
  const r = rig();
  await r.login.start(CB);
  eq(await r.login.finish(denied(7)), 'stale', 'a refusal of something else');
  eq(await r.login.finish(new URLSearchParams()), 'stale', 'a return with nothing in it');
  eq(state(r), 'waiting', 'still waiting');
  eq(await r.login.finish(denied(1)), 'refused', 'refused');
  eq(state(r), 'refused', 'and says so');
  await r.login.start(CB);
  eq(await r.login.finish(back(2, null)), 'refused', 'a return with no verifier');
  eq([state(r), r.saved.length, r.calls.swap], ['refused', 0, 0], 'nothing swapped');
}
{ // Too slow.
  const r = rig();
  await r.login.start(CB);
  r.now += 15 * 60_000 - 1;
  eq(state(r), 'waiting', 'just in time');
  r.now += 1;
  eq(state(r), 'expired', '15 minutes on');
  eq(await r.login.finish(back(1)), 'stale', 'too late');
  eq([state(r), r.saved.length], ['expired', 0], 'still expired');
  // The same with nobody having asked for the status in between.
  await r.login.start(CB);
  r.now += 15 * 60_000;
  eq(await r.login.finish(back(2)), 'stale', 'too late, unasked');
  eq([state(r), r.calls.swap], ['expired', 0], 'and expired');
}
{ // No network.
  const r = rig();
  r.broken.request = 'down';
  eq(await r.login.start(CB), { state: 'unreachable' }, 'offline at the start');
  eq(r.opened, [], 'nothing opened');
}
for (const step of ['swap', 'identity'] as const) {
  const r = rig();
  await r.login.start(CB);
  r.broken[step] = 'down';
  eq(await r.login.finish(back(1)), 'unreachable', `offline at the ${step}`);
  eq([state(r), r.saved.length], ['unreachable', 0], 'nothing saved');
}
{ // Discogs says no.
  const r = rig();
  r.broken.request = 401;
  eq(await r.login.start(CB), { state: 'failed' }, 'a 401 at the start');
  r.broken = { swap: 401 };
  await r.login.start(CB);
  eq(await r.login.finish(back(2)), 'failed', 'a 401 at the swap');
  eq([state(r), r.saved.length], ['failed', 0], 'nothing saved');
}
{ // Nowhere to save it.
  const r = rig({ saveThrows: true });
  await r.login.start(CB);
  eq(await r.login.finish(back(1)), 'failed', 'the settings file refused');
  eq(state(r), 'failed', 'and says so');
}
{ // A copy of Booth with no key.
  const r = rig({ consumer: false });
  eq(await r.login.start(CB), { state: 'not_configured' }, 'no key');
  eq([r.calls.request, r.opened.length], [0, 0], 'nothing asked or opened');
}

// ---- Where Discogs sends people back to ----------------------------------------------------------
for (const [host, want] of [
  ['127.0.0.1:4748', '127.0.0.1:4748'], ['localhost:5173', 'localhost:5173'], ['[::1]:4747', '[::1]:4747'],
  ['evil.example:4747', 'localhost:4747'], ['localhost.evil.example:4747', 'localhost:4747'], ['192.168.1.9:4747', 'localhost:4747'],
]) eq(callbackUrl(host), `http://${want}/api/setup/discogs/callback`, `back to ${host}`);

console.log('OK: Discogs requests are signed, token answers are checked, and one approval connects once');
process.exit(0);
