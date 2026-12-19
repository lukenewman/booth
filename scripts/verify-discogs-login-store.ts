/**
 * The page's side of logging in to Discogs. Load-bearing:
 *  - an approval that lands while the page isn't looking (it was reloaded mid-wait) is noticed
 *    when the Discogs panel opens, so nobody connected is asked to log in again;
 *  - the server still remembering an old login doesn't hide that Discogs has since refused it;
 *  - a finished login starts one sync.
 *
 * Runs the real stores, compiled without reactivity, over a fake server.
 *
 * Run: bun run verify scripts/verify-discogs-login-store.ts
 */
import { plugin } from 'bun';
import { readFileSync } from 'node:fs';
import { compileModule } from 'svelte/compiler';

plugin({
  name: 'svelte-stores',
  setup(build) {
    const ts = new Bun.Transpiler({ loader: 'ts' });
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => ({
      contents: compileModule(ts.transformSync(readFileSync(path, 'utf8')), { generate: 'server', filename: path }).js.code,
      loader: 'js',
    }));
  },
});

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function eq(a: unknown, b: unknown, msg: string) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(`${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); }

const { discogsLogin } = await import('../src/lib/stores/discogsLogin.svelte');
const { hub } = await import('../src/lib/stores/hub.svelte');

/** What the server says: the login under way, and whether Discogs accepts what's saved. */
const server = { login: { state: 'idle' } as Record<string, unknown>, check: { status: 'no_token' } as Record<string, unknown> };
let calls: string[] = [];
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const call = `${init?.method ?? 'GET'} ${String(input)}`;
  calls.push(call);
  if (call === 'GET /api/setup/discogs') return Response.json(server.check);
  if (call.endsWith('/api/setup/discogs/login')) return Response.json(server.login);
  if (call === 'GET /api/library/hub') return Response.json({});
  if (call === 'GET /api/first-run') return Response.json({ step: 'question', releases: 0, tracks: 0, sources: [], canContinue: false, notes: [] });
  return Response.json({});
}) as unknown as typeof fetch;
const synced = () => calls.filter((c) => c === 'POST /api/sources/discogs/sync').length;
function pageReloaded() {
  discogsLogin.status = { state: 'idle' };
  hub.discogsProblem = 'invalid_token';
  hub.discogsUsername = null;
  calls = [];
}

// Approved between the reload and the panel opening.
pageReloaded();
server.login = { state: 'connected', username: 'tester' };
server.check = { status: 'ok', username: 'tester' };
await discogsLogin.resume();
await Bun.sleep(5);
eq([discogsLogin.status, hub.discogsProblem, hub.discogsUsername], [{ state: 'connected', username: 'tester' }, null, 'tester'], 'an approval that landed unseen');
eq([calls.includes('GET /api/library/hub'), synced()], [true, 1], 'refreshes Booth and syncs once');

// Connected once, refused since: the server's memory of the login isn't proof.
pageReloaded();
server.check = { status: 'invalid_token' };
await discogsLogin.resume();
await Bun.sleep(5);
eq([discogsLogin.status, hub.discogsProblem, synced()], [{ state: 'idle' }, 'invalid_token', 0], 'a login refused since still asks to log in again');

// Cancel pressed a moment after the approval landed.
pageReloaded();
server.login = { state: 'waiting', authorizeUrl: 'https://www.discogs.com/' };
await discogsLogin.resume();
eq(discogsLogin.status.state, 'waiting', 'a login still waiting is picked up');
server.check = { status: 'ok', username: 'tester' };
await discogsLogin.cancel();
await Bun.sleep(5);
eq([discogsLogin.status.state, hub.discogsProblem], ['idle', null], 'a cancel that came too late doesn’t leave "log in again" up');

// The ordinary way: press, wait, approved.
pageReloaded();
await discogsLogin.start();
server.login = { state: 'connected', username: 'tester' };
await Bun.sleep(2300);
eq([discogsLogin.status.state, hub.discogsProblem, synced()], ['connected', null, 1], 'a login watched to the end syncs once');

console.log('OK: Booth notices a Discogs login however the page missed it');
process.exit(0);
