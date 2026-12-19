/**
 * Which Discogs login Booth uses, and what's saved of it. Load-bearing:
 *  - nothing but letters and digits reaches the settings file;
 *  - an old pasted token is never sent to Discogs: it only means "log in again", and Disconnect
 *    clears it for good, even when `.env` still has one;
 *  - a saved login signs every request, and one Discogs stops accepting is noticed.
 *
 * The preload gives this script a throwaway settings file. Never touches the real Discogs.
 *
 * Run: bun run verify scripts/verify-discogs-credentials.ts
 */
import { existsSync, readFileSync } from 'node:fs';

// Whatever the repo's .env holds must not decide the outcome.
for (const k of ['DISCOGS_TOKEN', 'DISCOGS_ACCESS_TOKEN', 'DISCOGS_ACCESS_SECRET']) delete process.env[k];
process.env.DISCOGS_CONSUMER_KEY = 'fakeconsumerkey';
process.env.DISCOGS_CONSUMER_SECRET = 'fakeconsumersecret';

const { consumer, forgetLogin, hasOldToken, savedLogin, saveLogin } = await import('../src/lib/server/sources/discogs/credentials');
const { discogsFetch, DiscogsError } = await import('../src/lib/server/sources/discogs/api');
const { getUsername } = await import('../src/lib/server/sources/discogs/username');
const { loadSettingsFile, settingsPath } = await import('../src/lib/server/settings');
const { setEnv } = await import('../src/lib/server/env');

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const file = () => (existsSync(settingsPath()) ? readFileSync(settingsPath(), 'utf8') : '');
const value = (key: string) => file().match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1];

assert(settingsPath().includes('booth-verify-settings-'), `a throwaway settings file, not ${settingsPath()}`);

const auths: string[] = [];
let answer: () => Response | Promise<Response> = () => fail('a fetch nobody expected');
globalThis.fetch = (async (_: unknown, init: RequestInit = {}) => {
  auths.push(new Headers(init.headers).get('authorization') ?? '');
  return answer();
}) as unknown as typeof fetch;
async function refused(error: string, status: number, why: string) {
  try { await discogsFetch('/oauth/identity'); } catch (e) {
    assert(e instanceof DiscogsError && e.payload.error === error && e.status === status, `${why}: ${e}`);
    return;
  }
  fail(`${why}: no error`);
}

// ---- Nothing saved, then an old token ------------------------------------------------------------
assert(same(consumer(), { key: 'fakeconsumerkey', secret: 'fakeconsumersecret' }), 'the app’s key from the environment');
assert(savedLogin() === null && !hasOldToken(), 'nothing saved');
await refused('no_token', 500, 'not connected');
setEnv('DISCOGS_TOKEN', 'OldPastedToken1234567890');
assert(hasOldToken() && savedLogin() === null, 'an old token is not a login');
await refused('invalid_token', 401, 'an old token asks for a new login');
assert(auths.length === 0, 'and is never sent');

// ---- Saving --------------------------------------------------------------------------------------
const L = { token: 'AccessToken1234567890', secret: 'AccessSecret1234567890' };
const before = file();
for (const bad of ['short', `${L.secret}\nX=1`, `${L.secret}=`, `${L.secret} x`, `${L.secret}\n`, 'a'.repeat(101)]) {
  for (const login of [{ ...L, secret: bad }, { ...L, token: bad }]) {
    let threw = false;
    try { saveLogin(login); } catch (e) { threw = true; assert(!String(e).includes(bad), 'the error doesn’t repeat the value'); }
    assert(threw, `refuses ${JSON.stringify(bad)}`);
  }
}
assert(file() === before && savedLogin() === null, 'a refused login leaves the file alone');
saveLogin(L);
assert(value('DISCOGS_ACCESS_TOKEN') === L.token && value('DISCOGS_ACCESS_SECRET') === L.secret && value('DISCOGS_TOKEN') === '', `saved: ${file()}`);
assert(same(savedLogin(), L) && !hasOldToken(), 'and in use at once');

// ---- Using it ------------------------------------------------------------------------------------
answer = () => Response.json({ username: 'tester' });
assert((await getUsername()) === 'tester', 'the username');
assert(auths[0].startsWith('OAuth ') && auths[0].includes(`oauth_token="${L.token}"`) && auths[0].includes('oauth_consumer_key="fakeconsumerkey"'), auths[0]);
await getUsername();
assert(auths.length === 1, 'the username is asked for once');
await discogsFetch('/a'); await discogsFetch('/b');
assert(auths[1] !== auths[2], 'every request is signed afresh');
// Revoked on discogs.com: any refused request means the username is asked for again, and refused.
answer = () => new Response('no', { status: 401 });
await refused('invalid_token', 401, 'revoked');
let noticed = false;
try { await getUsername(); } catch (e) { noticed = e instanceof DiscogsError && e.status === 401; }
assert(noticed, 'a revoked login isn’t hidden by the remembered username');

// A username still on its way when the login changes belongs to the old login.
let release!: () => void;
answer = async () => { await new Promise<void>((r) => (release = r)); return Response.json({ username: 'old' }); };
const slow = getUsername();
await Bun.sleep(1);
saveLogin({ token: 'OtherToken12345678901', secret: 'OtherSecret1234567890' });
release();
await slow;
answer = () => Response.json({ username: 'new' });
assert((await getUsername()) === 'new', 'the new login’s own username');

// A copy of Booth with no key can't sign: the same "log in again", which then says why.
setEnv('DISCOGS_CONSUMER_SECRET', '');
assert(consumer() === null, 'half a key is none');
const sent = auths.length;
await refused('invalid_token', 401, 'no key to sign with');
assert(auths.length === sent, 'and nothing is sent');
setEnv('DISCOGS_CONSUMER_SECRET', 'fakeconsumersecret');

// ---- Disconnect ------------------------------------------------------------------------------------
forgetLogin();
for (const k of ['DISCOGS_ACCESS_TOKEN', 'DISCOGS_ACCESS_SECRET', 'DISCOGS_TOKEN']) assert(value(k) === '', `${k} is emptied, not left out: ${file()}`);
assert(savedLogin() === null && !hasOldToken(), 'disconnected');
process.env.DISCOGS_TOKEN = 'OldPastedToken1234567890'; // a restart, with the old token still in .env
loadSettingsFile();
assert(savedLogin() === null && !hasOldToken(), 'and it stays that way');
await refused('no_token', 500, 'disconnected means not connected');

console.log('OK: only a real Discogs login is saved, signed with and forgotten');
process.exit(0);
