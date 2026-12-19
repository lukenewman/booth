/**
 * Logging in with Discogs, against a fake Discogs. Load-bearing:
 *  - every request is signed the way Discogs asks, with a fresh nonce each time;
 *  - token answers are checked before anything can be saved from them.
 *
 * Never touches the real Discogs: the global fetch is replaced with one that fails the run.
 *
 * Run: bun run verify scripts/verify-discogs-login.ts
 */
import { accessToken, authorizeUrl, oauthHeader, requestToken } from '../src/lib/server/sources/discogs/oauth';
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

console.log('OK: Discogs requests are signed and token answers are checked');
process.exit(0);
