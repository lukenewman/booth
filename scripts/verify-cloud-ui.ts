/**
 * The phone app in cloud mode, driven in headless Chrome against a local Booth
 * Cloud on a scratch data directory. Load-bearing, in order:
 *  (a) with no token the sign-in screen shows the pairing instructions;
 *  (b) /pair#<code> claims the code: the cookie is set, the URL loses the code,
 *      and before any snapshot the waiting screen shows;
 *  (c) a snapshot arriving swaps the waiting screen for the library, live, and
 *      the status line says "Updated from your Mac";
 *  (d) starring a track in the UI logs a phone edit, and the status line counts it;
 *  (e) an edit from the Mac reaches the open screen over the event stream, no reload;
 *  (f) revoking the phone sends it back to the sign-in screen;
 *  (g) no player bar, play buttons, cover upload, rename or takeover controls,
 *      and nothing on screen asks for what needs the Mac (a request that does
 *      gets the toast "This needs your Mac."; a release's photos and videos,
 *      loaded in the background, say quietly that they aren't available);
 *  (h) no Content-Security-Policy violations and no uncaught errors throughout;
 *      a sign-in or pairing chunk that fails to load says Booth Cloud can't be
 *      reached (Try again reloads the page) instead of leaving a blank page;
 *      a release's YouTube video embeds without a violation;
 *  (i) live updates keep the phone's place: its own edits come back without a
 *      list reload, a change from elsewhere reloads the rows already loaded
 *      (past the first page) in place, and open Discogs results survive one;
 *      a reload that errs leaves the list alone, a change that lands while a
 *      scroll page is loading reloads once that page is in, and a steady stream
 *      of changes still reloads within about 2 s; only one reload runs at a time,
 *      so a slow, older answer never lands on top of a newer one;
 *  (j) passkeys, on a virtual authenticator: a save the cloud refuses says the
 *      browser can't; a cancelled prompt says the passkey wasn't saved; after pairing, "Save a passkey for next time" saves one;
 *      with the cookies cleared, "Sign in with your passkey" loads the app; once
 *      the phone is revoked, the passkey sign-in says it didn't work. Every
 *      sign-in and paired screen keeps the pairing instructions.
 *
 * The page is served as http://localhost (a secure context with a valid RP ID).
 *
 * Builds the cloud app first (BOOTH_UI_SKIP_BUILD=1 to reuse cloud/public).
 * Screenshots and the console capture go to BOOTH_UI_OUT (default: a temp dir,
 * printed at the end). Skips cleanly when Chrome isn't installed (CHROME_PATH
 * to point elsewhere). Dependency-free: raw CDP over Bun's WebSocket.
 *
 * Run: bun verify scripts/verify-cloud-ui.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud, LIMITS } from '../cloud/server';
import { expectedMigration } from '../cloud/library';
import { makeFixture } from './edits-fixture';

const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!existsSync(CHROME)) {
  console.log(`SKIP: Chrome not found at ${CHROME} (set CHROME_PATH); the cloud UI check needs it`);
  process.exit(0);
}

const root = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'booth-cloud-ui-'));
const outDir = process.env.BOOTH_UI_OUT ?? join(tmpdir(), 'booth-cloud-ui-out');
mkdirSync(outDir, { recursive: true });
const userDataDir = join(scratch, 'chrome');
let chrome: ReturnType<typeof Bun.spawn> | null = null;
let server: ReturnType<typeof Bun.serve> | null = null;
let cloud: ReturnType<typeof createCloud> | null = null;
const consoleLines: string[] = [];
/** Every /api request the page makes, as "METHOD /path?query". */
const requests: string[] = [];
const problems: string[] = [];

let cleanedUp = false;
/** Synchronous and idempotent, so it can run from any exit path. */
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  try { chrome?.kill(); } catch { /* gone */ }
  Bun.spawnSync(['pkill', '-f', `user-data-dir=${userDataDir}`]);
  try { server?.stop(true); } catch { /* stopped */ }
  try { cloud?.close(); } catch { /* closed */ }
  try { writeFileSync(join(outDir, 'console.txt'), consoleLines.join('\n') + '\n'); } catch { /* best effort */ }
  rmSync(scratch, { recursive: true, force: true });
}
// Whatever ends the run (a failed assertion, a thrown error, a rejected await), Chrome, the
// server and the scratch directory go with it.
process.on('exit', cleanup);
process.on('uncaughtException', (e) => fail(`uncaught: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
process.on('unhandledRejection', (e) => fail(`unhandled rejection: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  cleanup();
  process.exit(1);
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
// The hard-kill backstop: a stuck socket or Chrome must not hang the run.
setTimeout(() => fail('timed out after 180 s'), 180_000).unref();

// ---- Build ------------------------------------------------------------------------------------
if (process.env.BOOTH_UI_SKIP_BUILD !== '1') {
  const b = Bun.spawnSync(['bun', 'run', 'build:cloud'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  assert(b.exitCode === 0, `build:cloud failed: ${b.stdout.toString().slice(-600)}${b.stderr.toString().slice(-600)}`);
}
assert(existsSync(join(root, 'cloud/public/index.html')), 'cloud/public/index.html missing: build the cloud app');

// ---- A local cloud ----------------------------------------------------------------------------
const SECRET = crypto.getRandomValues(new Uint8Array(24)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
const migrationsDir = join(root, 'src/lib/server/db/migrations');
cloud = createCloud({ dataDir: join(scratch, 'cloud'), migrationsDir, setupSecret: SECRET, publicDir: join(root, 'cloud/public') });
const c = cloud;
server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => c.fetch(req, srv), idleTimeout: 60, maxRequestBodySize: LIMITS.snapshot + 1024 * 1024 });
// The page goes to localhost: passkeys need a secure context and a domain RP ID, which an IP isn't.
const base = `http://localhost:${server.port}`;
const apiBase = `http://127.0.0.1:${server.port}`;

async function api(method: string, path: string, opts: { token?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(apiBase + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const setup = await api('POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
assert(setup.status === 200, `setup: ${setup.status}`);
const desk = setup.data.token as string;

// The Mac's library: one release of three tracks, each with a local file, so the desktop would offer play.
const fx = makeFixture();
for (const t of fx.tracks) fx.db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'test')`).run(t, `file-${t}`);
fx.db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('release', ?, 'local', 'rel', 'test')`).run(fx.release);
// And a Discogs link, so opening it loads its photos and videos (which, with no Discogs token on
// this cloud, need the Mac: the release says so quietly, with no toast).
fx.db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('release', ?, 'discogs', '1234567', 'test')`).run(fx.release);
// Enough releases that the list pages (200 a page): 261 in all.
const extra: string[] = [];
for (let i = 0; i < 260; i++) {
  const id = `XR${String(i).padStart(4, '0')}`;
  extra.push(id);
  fx.db.prepare(`INSERT INTO release (id, title, artist_id, year) VALUES (?, ?, ?, 1999)`).run(id, `Filler ${i}`, fx.artist);
  fx.db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('release', ?, 'local', ?, 'test')`).run(id, `rel-${id}`);
}
const TOTAL_RELEASES = 261;

// ---- Chrome over CDP --------------------------------------------------------------------------
chrome = Bun.spawn([CHROME, '--headless=new', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank'], { stdout: 'ignore', stderr: 'ignore' });
const portFile = join(userDataDir, 'DevToolsActivePort');
for (let i = 0; i < 100 && !existsSync(portFile); i++) await Bun.sleep(100);
assert(existsSync(portFile), 'Chrome did not start (no DevToolsActivePort)');
const cdpPort = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
let targets: { type: string; webSocketDebuggerUrl: string }[] = [];
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json() as typeof targets; } catch { /* not yet */ }
  if (targets.some((t) => t.type === 'page')) break;
  await Bun.sleep(100);
}
const page = targets.find((t) => t.type === 'page');
assert(page, 'no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise<void>((ok, bad) => { ws.onopen = () => ok(); ws.onerror = () => bad(new Error('CDP socket failed')); });
let nextId = 1;
const pending = new Map<number, { ok: (v: any) => void; bad: (e: Error) => void }>();
ws.onmessage = (ev) => {
  const msg = JSON.parse(String(ev.data));
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id)!;
    pending.delete(msg.id);
    if (msg.error) p.bad(new Error(msg.error.message)); else p.ok(msg.result);
    return;
  }
  const p = msg.params;
  if (msg.method === 'Runtime.consoleAPICalled') {
    const text = (p.args as any[]).map((a) => a.value ?? a.description ?? '').join(' ');
    consoleLines.push(`[console.${p.type}] ${text}`);
    if (text.startsWith('CSP-VIOLATION')) problems.push(text);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const d = p.exceptionDetails;
    const text = `${d.text} ${d.exception?.description ?? ''}`.trim();
    consoleLines.push(`[exception] ${text}`);
    problems.push(`uncaught: ${text}`);
  } else if (msg.method === 'Network.requestWillBeSent') {
    const u = new URL(p.request.url);
    if (u.pathname.startsWith('/api/')) requests.push(`${p.request.method} ${u.pathname}${u.search}`);
  } else if (msg.method === 'Fetch.requestPaused') {
    // Only while a step intercepts requests: let them through unless it holds or fails one.
    void (onPaused ?? continueRequest)(p);
  } else if (msg.method === 'Log.entryAdded') {
    const e = p.entry;
    consoleLines.push(`[log.${e.source}.${e.level}] ${e.text}${e.url ? ` (${e.url})` : ''}`);
    if (e.source === 'security' || /Content Security Policy/i.test(e.text)) problems.push(`CSP: ${e.text}`);
  }
};
type Paused = { requestId: string; request: { url: string } };
let onPaused: ((p: Paused) => unknown) | null = null;
// A request can be gone by the time it's let through (a navigation, or interception turned off).
const continueRequest = (p: Paused) => send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => undefined);
function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((ok, bad) => pending.set(id, { ok, bad }));
}
async function js<T = unknown>(expression: string): Promise<T> {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value as T;
}
async function waitFor(expression: string, label: string, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await js<boolean>(`!!(${expression})`).catch(() => false)) return;
    await Bun.sleep(100);
  }
  fail(`timed out waiting for ${label}`);
}
/** Wait on something this script knows (not the page). */
async function until(cond: () => boolean, label: string, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (cond()) return; await Bun.sleep(50); }
  fail(`timed out waiting for ${label}`);
}
const bodyText = () => js<string>('document.body.innerText');
const hasText = (s: string) => `document.body.innerText.includes(${JSON.stringify(s)})`;
/** A real pointer tap at the element's centre, not a synthetic click. */
async function tap(selector: string) { return tapEl(`document.querySelector(${JSON.stringify(selector)})`, selector); }
async function tapEl(element: string, label: string) {
  const box = await js<{ x: number; y: number } | null>(`(() => {
    const el = ${element};
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert(box, `nothing to tap at ${label}`);
  if (process.env.BOOTH_UI_DEBUG) console.log('tap', label, box, await js(`(() => { const e = document.elementFromPoint(${box.x}, ${box.y}); return e ? e.outerHTML.slice(0, 160) : null; })()`));
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
}
async function screenshot(name: string, selector?: string) {
  let clip: Record<string, number> | undefined;
  if (selector) {
    const r = await js<{ x: number; y: number; width: number; height: number } | null>(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
    assert(r && r.width > 0, `nothing to screenshot at ${selector}`);
    clip = { ...r, scale: 1 };
  }
  const shot = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
  const file = join(outDir, `${name}.png`);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return file;
}
async function navigate(url: string) {
  await send('Page.navigate', { url });
  await waitFor(`document.readyState === 'complete'`, `load of ${url}`);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
// A platform authenticator that holds discoverable credentials and verifies the user.
await send('WebAuthn.enable');
const { authenticatorId } = await send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } });
// Violations reported to the page land in the console capture (injected scripts run regardless of the CSP).
await send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('securitypolicyviolation', (e) => console.error('CSP-VIOLATION', e.violatedDirective, e.blockedURI));` });

const shots: string[] = [];
const PAIR_HOW = 'On your Mac: Booth → Sources → Booth Cloud → Add a phone.';
const buttonNamed = (name: string) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(name)})`;

// ---- (a) No token: the sign-in screen ---------------------------------------------------------
await navigate(`${base}/`);
await waitFor(hasText('On your Mac: Booth → Sources → Booth Cloud → Add a phone.'), 'the sign-in screen');
assert(!(await js<boolean>(`!!document.querySelector('.mshell')`)), 'the app shell is not mounted when signed out');
assert(await js<boolean>(`!!${buttonNamed('Sign in with your passkey')}`), 'the sign-in screen offers a passkey');
shots.push(await screenshot('a-sign-in'));

// ---- (b) Pair through /pair#<code>; before a snapshot, the waiting screen ---------------------
const pair = await api('POST', '/api/cloud/v1/pair', { token: desk });
assert(pair.status === 200 && typeof pair.data.code === 'string', `pairing code: ${pair.status}`);
await navigate(`${base}/pair#${pair.data.code}`);
await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Continue')`, 'the paired screen');
assert(await js<boolean>(hasText(PAIR_HOW)), 'the paired screen keeps the pairing instructions');
// (j) A save the cloud refuses (the authenticator reports no user presence): the browser can't.
await send('WebAuthn.setResponseOverrideBits', { authenticatorId, isBadUP: true });
await tapEl(buttonNamed('Save a passkey for next time'), 'Save a passkey');
await waitFor(hasText('This browser can’t save a passkey; you can pair again from your Mac.'), 'the can\'t-save message');
assert(await js<boolean>(`!!${buttonNamed('Continue')}`), 'the phone can still go on without a passkey');
shots.push(await screenshot('j-save-refused'));
// (j) The person cancels the browser's prompt (NotAllowedError): not saved, not "can't".
await js(`(() => { const create = navigator.credentials.create.bind(navigator.credentials); navigator.credentials.create = () => { navigator.credentials.create = create; return Promise.reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError')); }; })()`);
await tapEl(buttonNamed('Save a passkey for next time'), 'Save a passkey (cancelled)');
await waitFor(hasText('Passkey not saved. You can try again, or continue without one.'), 'the cancelled message');
assert(!(await js<boolean>(hasText('can’t save a passkey'))), 'a cancel doesn\'t say the browser can\'t');
assert(await js<boolean>(`!!${buttonNamed('Continue')} && !!${buttonNamed('Save a passkey for next time')}`), 'after a cancel the phone can try again or go on');
await send('WebAuthn.setResponseOverrideBits', { authenticatorId, isBadUP: false });
// The authenticator kept the refused credential; drop it so only the saved one is offered later.
await send('WebAuthn.clearCredentials', { authenticatorId });
const cookies = (await send('Network.getCookies', { urls: [base] })).cookies as { name: string; httpOnly: boolean }[];
const tokenCookie = cookies.find((k) => k.name === 'booth_token');
assert(tokenCookie?.httpOnly, `the HttpOnly booth_token cookie is set: ${JSON.stringify(cookies.map((k) => k.name))}`);
assert(!(await js<boolean>(`document.cookie.includes('booth_token')`)), 'the token is out of reach of page scripts');
const afterClaim = await js<{ path: string; hash: string }>(`({ path: location.pathname, hash: location.hash })`);
assert(afterClaim.path === '/' && afterClaim.hash === '', `the spent code leaves the URL as soon as it's claimed: ${JSON.stringify(afterClaim)}`);
await send('Page.reload');
await waitFor(hasText('Waiting for your Mac to send your library.'), 'the app (waiting) after a refresh on the paired screen, not "expired"');
await navigate(`${base}/pair#${pair.data.code}`);
await waitFor(hasText('That code has expired.'), 'the used code refused');
await navigate(`${base}/`);
await waitFor(hasText('Waiting for your Mac'), 'the waiting screen');
const pair2 = await api('POST', '/api/cloud/v1/pair', { token: desk });
await navigate(`${base}/pair#${pair2.data.code}`);
await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Continue')`, 'the paired screen');
// (j) Save a passkey after pairing.
await tapEl(buttonNamed('Save a passkey for next time'), 'Save a passkey');
await waitFor(hasText('Saved. Next time, sign in with your passkey.'), 'the saved message');
assert(!(await js<boolean>(`!!${buttonNamed('Save a passkey for next time')}`)), 'no second save offered once saved');
assert(await js<boolean>(hasText(PAIR_HOW)), 'the saved screen keeps the pairing instructions');
const held = (await send('WebAuthn.getCredentials', { authenticatorId })).credentials as { isResidentCredential: boolean; rpId: string }[];
assert(held.length === 1 && held[0].isResidentCredential && held[0].rpId === 'localhost', `one discoverable passkey for localhost: ${JSON.stringify(held.map((k) => ({ resident: k.isResidentCredential, rpId: k.rpId })))}`);
shots.push(await screenshot('j-passkey-saved'));
await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Continue').click()`);
await waitFor(hasText('Waiting for your Mac to send your library. Open Booth on your Mac and connect it to Booth Cloud.'), 'the waiting screen');
const loc = await js<{ path: string; hash: string }>(`({ path: location.pathname, hash: location.hash })`);
assert(loc.path === '/' && loc.hash === '', `the URL drops the code: ${JSON.stringify(loc)}`);
const devices = await api('GET', '/api/cloud/v1/devices', { token: desk });
const phones = (devices.data.devices as { id: string; name: string; kind: string }[]).filter((d) => d.kind !== 'desktop');
assert(phones.length === 2 && phones.every((d) => d.name === 'iPhone'), `the phone is named from its user agent: ${JSON.stringify(devices.data.devices)}`);
// The one this browser holds now: the second pairing's.
const phone = phones.at(-1)!;

// An expired or used code: the one message and the way to pair, nothing else.
await navigate(`${base}/pair#${pair.data.code}`);
await waitFor(hasText('That code has expired. Make a new one on your Mac.'), 'the expired-code message');
const expiredLines = (await bodyText()).split('\n').map((l) => l.trim()).filter(Boolean);
assert(JSON.stringify(expiredLines) === JSON.stringify(['That code has expired. Make a new one on your Mac.', PAIR_HOW]), `nothing but the message and the way to pair: ${JSON.stringify(expiredLines)}`);
await navigate(`${base}/`);
await waitFor(hasText('Waiting for your Mac'), 'the waiting screen again (still paired)');
await js(`window.__noReload = 1`);

// ---- (c) The snapshot arrives: the library, live --------------------------------------------
const snapFile = join(scratch, 'snap.db');
fx.db.exec(`VACUUM INTO '${snapFile}'`);
const put = await api('PUT', '/api/cloud/v1/snapshot', {
  token: desk, body: Bun.gzipSync(readFileSync(snapFile)),
  headers: { 'booth-migration': expectedMigration(migrationsDir), 'booth-edits-through': '0' },
});
assert(put.status === 200, `snapshot: ${put.status} ${JSON.stringify(put.data)}`);
await waitFor(`document.querySelector('.card-btn')`, 'the library list after the snapshot');
await waitFor(hasText('Updated from your Mac'), 'the status line');
assert(await js<boolean>(`window.__noReload === 1`), 'the library appeared without a page reload');
shots.push(await screenshot('c-library'));
shots.push(await screenshot('c-status-line', '.status-line'));

// ---- (i) Live updates keep the phone's place --------------------------------------------------
const cards = `document.querySelectorAll('.card-btn').length`;
// Whichever ancestor of the grid actually scrolls.
const scroller = `(() => { for (let e = document.querySelector('.card-btn'); e; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(e).overflowY)) return e; return document.scrollingElement; })()`;
await waitFor(`${cards} === 200`, 'the first page of releases');
await js(`${scroller}.scrollTop = 1e6`);
await waitFor(`${cards} === ${TOTAL_RELEASES}`, 'the second page after scrolling');
await js(`${scroller}.scrollTop = 4000`);
const listReqs = () => requests.filter((r) => r.startsWith('GET /api/library/releases?') && !r.includes('limit=1&') && !r.endsWith('limit=1'));
// This phone's own edit: the status line counts it, the list isn't fetched again.
let before = listReqs().length;
const vet = await js<number>(`fetch('/api/library/releases/${extra[0]}/vet', { method: 'PUT' }).then((r) => r.status)`);
assert(vet === 200, `the phone vets a release: ${vet}`);
await waitFor(hasText('1 edit waiting for your Mac'), 'the status line counting its own edit');
await Bun.sleep(1000);
assert(listReqs().length === before, `its own edit's echo reloads no list: ${listReqs().slice(before).join(', ')}`);
assert((await js<number>(cards)) === TOTAL_RELEASES && (await js<number>(`${scroller}.scrollTop`)) > 0, 'the list and its scroll are untouched');
// Another device's edit (the Mac's): the rows already loaded are fetched again, all of them, in place.
before = listReqs().length;
const macVet = await api('POST', '/api/cloud/v1/edits', { token: desk, json: { entries: [{ at: new Date().toISOString(), body: { type: 'release.vet', releaseId: extra[1], vetted: true } }] } });
assert(macVet.status === 200, `the Mac's edit: ${macVet.status}`);
await until(() => listReqs().length > before, 'a list reload after the Mac\'s edit');
const reload = listReqs().slice(before);
assert(reload.length === 1 && reload[0].includes(`limit=${TOTAL_RELEASES}`) && reload[0].includes('offset=0'), `one reload of the ${TOTAL_RELEASES} rows loaded: ${reload.join(', ')}`);
await Bun.sleep(500);
assert((await js<number>(cards)) === TOTAL_RELEASES, `still ${TOTAL_RELEASES} rows after the reload: ${await js(cards)}`);
assert((await js<number>(`${scroller}.scrollTop`)) > 0, 'the scroll position survives the reload');

// A reload that errs leaves the rows alone (it used to swap in the error's empty list).
const vetFromMac = (releaseId: string, vetted: boolean) => api('POST', '/api/cloud/v1/edits', { token: desk, json: { entries: [{ at: new Date().toISOString(), body: { type: 'release.vet', releaseId, vetted } }] } });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/library/releases?*', requestStage: 'Request' }] });
let failed = 0;
onPaused = (p) => {
  if (!p.request.url.includes(`limit=${TOTAL_RELEASES}`)) return continueRequest(p);
  failed++;
  return send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 500, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: btoa('{"error":"internal"}') }).catch((e) => fail(`failing the reload: ${e.message}`));
};
assert((await vetFromMac(extra[2], true)).status === 200, 'the Mac\'s second edit');
await until(() => failed > 0, 'the in-place reload (answered with a 500)');
await Bun.sleep(500);
assert((await js<number>(cards)) === TOTAL_RELEASES, `a failed reload leaves the ${TOTAL_RELEASES} rows: ${await js(cards)}`);

// A change while a scroll page is loading: the reload waits for the page, then runs.
await js(`${scroller}.scrollTop = 0`);
await navigate(`${base}/`);
await waitFor(`${cards} === 200`, 'the first page again');
let heldPage: Paused | null = null;
onPaused = (p) => {
  if (p.request.url.includes('offset=200')) { heldPage = p; return; }
  return continueRequest(p);
};
await js(`${scroller}.scrollTop = 1e6`);
await until(() => heldPage !== null, 'the second page requested (and held)');
before = listReqs().length;
assert((await vetFromMac(extra[3], true)).status === 200, 'the Mac\'s edit during the scroll page');
await Bun.sleep(1200);
assert(listReqs().length === before, `no in-place reload over a page still loading: ${listReqs().slice(before).join(', ')}`);
await continueRequest(heldPage!);
await waitFor(`${cards} === ${TOTAL_RELEASES}`, 'the second page in');
await until(() => listReqs().slice(before).some((r) => r.includes(`limit=${TOTAL_RELEASES}`) && r.includes('offset=0')), 'the reload, once the page was in');
onPaused = null;
await send('Fetch.disable');
await js(`window.__noReload = 1`);

// A steady stream of changes (one every 300 ms for 4 s) still reloads within about 2 s, not only
// once it stops.
before = listReqs().length;
const streamStart = Date.now();
let firstReloadAt = 0;
const stream = (async () => { for (let i = 0; Date.now() - streamStart < 4000; i++) { await vetFromMac(extra[4 + (i % 20)], i % 2 === 0); await Bun.sleep(300); } })();
await until(() => listReqs().length > before, 'a reload during the stream', 6000);
firstReloadAt = Date.now() - streamStart;
await stream;
assert(firstReloadAt < 3000, `the first reload came ${firstReloadAt} ms into a steady stream (want ≤ ~2 s)`);
await Bun.sleep(1000);
assert((await js<number>(cards)) === TOTAL_RELEASES, `still ${TOTAL_RELEASES} rows after the stream`);

// One in-place reload at a time: a change while one is in flight reruns it once that one is done,
// so an older, slower answer can never land on top of a newer one.
await Bun.sleep(2500);
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/library/releases?*', requestStage: 'Request' }] });
let slowReload: Paused | null = null;
let reloadsSeen = 0;
onPaused = (p) => {
  if (!p.request.url.includes(`limit=${TOTAL_RELEASES}`)) return continueRequest(p);
  reloadsSeen++;
  if (!slowReload) { slowReload = p; return; }
  return continueRequest(p);
};
assert((await vetFromMac(extra[30], true)).status === 200, 'the Mac\'s edit before the slow reload');
await until(() => slowReload !== null, 'the first reload (held, so it is slow)');
assert((await vetFromMac(extra[31], true)).status === 200, 'the Mac\'s edit during the slow reload');
await Bun.sleep(1500);
assert(reloadsSeen === 1, `one reload in flight at a time (saw ${reloadsSeen})`);
// The slow one answers with rows that are out of date by now; the rerun after it must replace them.
const heldUrl = new URL(slowReload!.request.url);
const staleRows = (await api('GET', heldUrl.pathname + heldUrl.search, { token: desk })).data;
staleRows.items[0].title = 'Stale row';
await send('Fetch.fulfillRequest', { requestId: slowReload!.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(staleRows)).toString('base64') });
await until(() => reloadsSeen === 2, 'the rerun once the slow reload is done');
await waitFor(`!${hasText('Stale row')}`, 'the newer reload\'s rows on screen');
await Bun.sleep(500);
assert(reloadsSeen === 2 && !(await js<boolean>(hasText('Stale row'))), `the newer rows win, with no third reload (saw ${reloadsSeen})`);
onPaused = null;
await send('Fetch.disable');

// ---- (g) Nothing that needs the Mac ------------------------------------------------------------
const desktopOnly = `[...document.querySelectorAll('.bar .transport, .player-bar, audio, .idx-transport, .index.playable, .cover-btn, .cover-file, .title-edit, .record-cta, .takeover, [aria-label^="Play"], [title^="Play"]')].map((e) => e.className || e.tagName)`;
assert((await js<string[]>(desktopOnly)).length === 0, `no desktop-only controls in the library: ${await js(desktopOnly)}`);
await tap(`.card-btn[data-id="${fx.release}"]`);
await waitFor(`document.querySelectorAll('.track-row').length === 3`, 'the release tracklist');
assert((await js<string[]>(desktopOnly)).length === 0, `no play buttons, cover upload, rename or takeover on the release: ${await js(desktopOnly)}`);
assert(!/let Booth manage|Record from vinyl|Change cover/.test(await bodyText()), 'no takeover, record or cover text on the release');
shots.push(await screenshot('g-release'));

// Nothing on these screens asked for something only the Mac can do; a request that does gets the toast.
// The release's photos and videos load in the background: their needs-Mac answer is a quiet note.
await waitFor(hasText('Photos and videos aren’t available on Booth Cloud.'), 'the quiet photos-and-videos note');
assert(requests.some((r) => r.startsWith(`GET /api/sources/discogs/releases/${fx.release}/media`)), 'the release asked for its photos and videos');
await Bun.sleep(300);
assert(!(await js<boolean>(hasText('This needs your Mac.'))), 'no needs-Mac toast from the library or the release');
await js(`fetch('/api/backup/run', { method: 'POST' }).then((r) => r.status)`);
await waitFor(hasText('This needs your Mac.'), 'the needs-Mac toast');

// A release whose videos include a YouTube one (a faked media answer; the video page is faked too):
// the embed loads under the CSP. A violation would be caught by the check at (h).
await tap('[aria-label="Back"]');
await waitFor(`document.querySelector('.card-btn[data-id="${fx.release}"]')`, 'the library again');
let framed = 0;
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/sources/discogs/releases/*/media*', requestStage: 'Request' }, { urlPattern: 'https://www.youtube-nocookie.com/*', requestStage: 'Request' }] });
onPaused = (p) => {
  const media = p.request.url.includes('/media');
  if (!media) framed++;
  const body = media
    ? JSON.stringify({ images: [], videos: [{ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'A video', youtubeId: 'dQw4w9WgXcQ' }] })
    : '<!doctype html><p>video</p>';
  return send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: media ? 'application/json' : 'text/html' }], body: Buffer.from(body).toString('base64') }).catch(() => undefined);
};
await tap(`.card-btn[data-id="${fx.release}"]`);
await waitFor(`document.querySelector('iframe.video-embed[src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"]')`, 'the YouTube embed');
await js(`document.querySelector('iframe.video-embed').scrollIntoView({ block: 'center' })`);
await until(() => framed > 0 || problems.some((x) => x.includes('frame-src')), 'the embed\'s request (or its CSP violation)');
assert(!problems.some((x) => /frame-src|youtube/.test(x)), `the CSP allows the YouTube embed: ${problems.join('; ')}`);
onPaused = null;
await send('Fetch.disable');
await waitFor(`document.querySelectorAll('.track-row').length === 3`, 'the release tracklist again');

// ---- (d) Star a track in the UI → a phone edit on the cloud ---------------------------------
const starOf = (i: number) => `document.querySelectorAll('.track-row')[${i}]?.querySelector('button.star')`;
// A tap at the star's centre must land on the star: on a phone its 44px touch box has a column of
// its own, and nothing (the track number) paints over it (BOO-136).
const starHit = await js<string>(`(() => { const s = ${starOf(0)}; s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); const y = r.top + r.height / 2; const miss = [r.left + 2, r.left + r.width / 2, r.right - 2].map((x) => document.elementFromPoint(x, y)).find((h) => !h || !s.contains(h)); return r.width >= 44 && r.height >= 44 && !miss ? 'ok' : \`\${r.width}x\${r.height}, a point inside it hits \${miss?.outerHTML.slice(0, 80)}\`; })()`);
assert(starHit === 'ok', `the star's 44×44 target is clear of the track number: ${starHit}`);
await tapEl(starOf(0), 'the first track\'s star');
let logged: { origin: string; body: { type: string; trackId: string } }[] = [];
for (let i = 0; i < 50; i++) {
  logged = (await api('GET', '/api/cloud/v1/edits?after=0', { token: desk })).data.entries;
  if (logged.some((e) => e.body.type === 'track.star')) break;
  await Bun.sleep(100);
}
const star = logged.find((e) => e.body.type === 'track.star');
assert(star && star.origin === 'phone' && star.body.trackId === fx.tracks[0], `the star is logged as a phone edit: ${JSON.stringify(logged)}`);
await waitFor(hasText('2 edits waiting for your Mac'), 'the status line counting both waiting edits');

// ---- (e) An edit from the Mac shows up live ---------------------------------------------------
const macEdit = await api('POST', '/api/cloud/v1/edits', { token: desk, json: { entries: [{ at: new Date().toISOString(), body: { type: 'track.note', trackId: fx.tracks[1], note: 'note from the mac' } }] } });
assert(macEdit.status === 200, `the Mac's edit: ${macEdit.status}`);
await waitFor(hasText('note from the mac'), "the Mac's note on the open release, over the event stream");
assert(await js<boolean>(`window.__noReload === 1`), 'no page reload for the live update');

// ---- (i, continued) Open Discogs results survive a change --------------------------------------
await js(`[...document.querySelectorAll('.tabbar button.tab')].find((b) => b.querySelector('.label')?.textContent === 'Search').click()`);
await waitFor(`document.querySelector('.mtoolbar input.search')`, 'the Search tab');
await js(`(() => { const i = document.querySelector('input.search'); i.value = 'kerri chandler'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const searches = () => requests.filter((r) => r.startsWith('GET /api/discogs/search'));
await waitFor(`document.querySelector('button.discogs-search')`, 'the Search Discogs row');
assert(searches().length === 0, 'typing alone never searches Discogs');
await tap('button.discogs-search');
await until(() => searches().length > 0, 'the Discogs search');
await waitFor(`document.querySelector('.discogs-block .heading')`, 'the Discogs results');
await Bun.sleep(300);
const searchesBefore = searches().length;
const libBefore = requests.length;
const listBefore = listReqs().length;
const macNote = await api('POST', '/api/cloud/v1/edits', { token: desk, json: { entries: [{ at: new Date().toISOString(), body: { type: 'track.note', trackId: fx.tracks[2], note: 'while adding' } }] } });
assert(macNote.status === 200, `the Mac's edit: ${macNote.status}`);
await until(() => requests.slice(libBefore).some((r) => r.startsWith('GET /api/cloud/v1/status')), 'the status refresh after the change');
await Bun.sleep(800);
assert(searches().length === searchesBefore, `no search re-run on a change: ${searches().join(', ')}`);
assert(listReqs().length === listBefore, `no list reload behind the open Discogs results: ${listReqs().slice(listBefore).join(', ')}`);
assert((await js<string>(`document.querySelector('input.search').value`)) === 'kerri chandler', 'the query is kept');
assert(await js<boolean>(`!!document.querySelector('.discogs-block .heading')`), 'the Discogs results stay open');

// ---- (j) Cookies gone: sign in with the passkey ------------------------------------------------
await send('Network.clearBrowserCookies');
await navigate(`${base}/`);
await waitFor(`${buttonNamed('Sign in with your passkey')}`, 'the sign-in screen without cookies');
assert(await js<boolean>(hasText(PAIR_HOW)), 'the sign-in screen keeps the pairing instructions');
await tapEl(buttonNamed('Sign in with your passkey'), 'Sign in with your passkey');
await waitFor(`document.querySelector('.card-btn')`, 'the library after the passkey sign-in');
await waitFor(hasText('Updated from your Mac'), 'the status line after the passkey sign-in');
const passkeyCookie = ((await send('Network.getCookies', { urls: [base] })).cookies as { name: string; httpOnly: boolean }[]).find((k) => k.name === 'booth_token');
assert(passkeyCookie?.httpOnly, 'the passkey sign-in set the HttpOnly cookie');
const whoAmI = await js<{ deviceId: string }>(`fetch('/api/cloud/v1/status').then((r) => r.json())`);
assert(whoAmI.deviceId === phone.id, `the passkey signs in as the phone that saved it: ${whoAmI.deviceId}`);
shots.push(await screenshot('j-passkey-signed-in'));

// ---- (f) Revoked: back to the sign-in screen ---------------------------------------------------
const revoke = await api('DELETE', `/api/cloud/v1/devices/${phone.id}`, { token: desk });
assert(revoke.status === 200 || revoke.status === 204, `revoke: ${revoke.status}`);
// The event stream closing usually gets there first; otherwise the next action does.
for (let i = 0; i < 20 && !(await js<boolean>(hasText('Add a phone.'))); i++) await Bun.sleep(100);
if (!(await js<boolean>(hasText('Add a phone.')))) await js(`fetch('/api/library/tracks/${fx.tracks[1]}/star', { method: 'PUT' }).then((r) => r.status)`);
await waitFor(hasText('On your Mac: Booth → Sources → Booth Cloud → Add a phone.'), 'the sign-in screen after the revoke');
assert(!(await js<boolean>(`!!document.querySelector('.mshell')`)), 'the app shell is gone once signed out');
// (j) The revoked phone's passkey went with it.
await tapEl(buttonNamed('Sign in with your passkey'), 'Sign in with your passkey');
await waitFor(hasText('That didn’t work. Try again, or pair this phone from Booth on your Mac.'), 'the passkey sign-in failure');
assert(await js<boolean>(hasText(PAIR_HOW)), 'the failure keeps the pairing instructions');
assert(!(await js<boolean>(`!!document.querySelector('.mshell')`)), 'no app after a refused passkey');
shots.push(await screenshot('j-passkey-refused'));

// ---- Pairing and first-load failures say what happened -------------------------------------
// Ten wrong codes from this address, then the page's own try is rate limited.
for (let i = 0; i < 10; i++) await api('POST', '/api/cloud/v1/pair/claim', { json: { code: `WRONG${i}`, deviceName: 'x' } });
await navigate(`${base}/pair#ANOTHER1`);
await waitFor(hasText('Too many tries. Wait a minute and try again.'), 'the rate-limit message');
// The first status check gets no answer: a "can't reach" screen with Try again, not a bare app.
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/cloud/v1/status*' }] });
onPaused = (p) => send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'InternetDisconnected' }).catch(() => undefined);
await navigate(`${base}/`);
await waitFor(hasText('Can’t reach Booth Cloud. Check your connection and try again.'), 'the unreachable screen');
assert(await js<boolean>(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Try again')`), 'a Try again button');
assert(!(await js<boolean>(`!!document.querySelector('.mshell')`)), 'no app mounted without an answer');
onPaused = null;
await send('Fetch.disable');
await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try again').click()`);
await waitFor(hasText('On your Mac: Booth → Sources → Booth Cloud → Add a phone.'), 'the sign-in screen after Try again');
// The sign-in screen's chunk doesn't load (offline, or a deploy replaced it): the same "can't reach"
// screen, not a blank page, and Try again loads it. Likewise the pairing screen says so.
const builtJs: string[] = [];
(function walk(d: string) { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.js') && builtJs.push(join(d, e.name)); })(join(root, 'cloud/public/_app'));
const chunksWith = (text: string) => builtJs.filter((f) => readFileSync(f, 'utf8').includes(text)).map((f) => '/' + f.split('/').pop());
async function withChunksFailing(names: string[], body: () => Promise<void>) {
  assert(names.length > 0, 'no chunk to fail');
  let failed = 0;
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/_app/immutable/*', requestStage: 'Request' }] });
  onPaused = (p) => {
    if (!names.some((n) => p.request.url.endsWith(n))) return continueRequest(p);
    failed++;
    return send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'InternetDisconnected' }).catch(() => undefined);
  };
  await body();
  assert(failed > 0, `the chunk request was failed (${names.join(', ')})`);
  onPaused = null;
  await send('Fetch.disable');
  await send('Network.setCacheDisabled', { cacheDisabled: false });
}
await withChunksFailing(chunksWith('Sign in with your passkey'), async () => {
  await navigate(`${base}/`);
  await waitFor(hasText('Can’t reach Booth Cloud. Check your connection and try again.'), 'the unreachable screen when the screens chunk fails');
});
// A chunk that failed may be one a deploy replaced: Try again reloads the whole page (fresh HTML
// naming the new chunks), not just the import again.
await js(`window.__beforeTryAgain = 1`);
await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try again').click()`);
await waitFor(hasText('On your Mac: Booth → Sources → Booth Cloud → Add a phone.'), 'the sign-in screen once Try again loads the chunk');
assert(await js<boolean>(`window.__beforeTryAgain === undefined`), 'Try again after a failed chunk reloads the page');
await withChunksFailing(chunksWith('Save a passkey for next time'), async () => {
  await navigate(`${base}/pair#NOCHUNK1`);
  await waitFor(hasText('Can’t reach Booth Cloud. Check your connection and reload this page.'), 'the pairing page\'s message when its chunk fails');
});
// The failed request and the refused claims are logged by the browser; only CSP and exceptions count below.

// ---- (h) No CSP violations, no uncaught errors ------------------------------------------------
await Bun.sleep(300);
assert(problems.length === 0, `console problems:\n  ${problems.join('\n  ')}`);

ws.close();
cleanup();
console.log(`OK: the phone app signs in, pairs, saves and uses a passkey, waits for the Mac and stays live (a–j)
screenshots: ${shots.join(', ')}
console:     ${join(outDir, 'console.txt')}`);
process.exit(0);
