/**
 * Discogs from Booth Cloud, against a fake Discogs. Load-bearing:
 *  - the client sends its authorization and user agent, tracks the rate limit and maps
 *    Discogs's errors the way the desktop always has;
 *  - the cloud answers search, release detail and photos with the very bodies the shared
 *    handlers (which the desktop routes call) give for the same Discogs data;
 *  - add/remove call Discogs's collection endpoints and answer like the desktop routes; only
 *    after Discogs agrees is a `discogs.changed` edit logged, from the phone;
 *  - Discogs errors pass through with the desktop's codes; a rate limit carries Retry-After;
 *  - with no token configured, every Discogs route answers 409 needs_mac.
 *
 * Never touches the real Discogs: the global fetch is replaced with one that fails the run.
 *
 * Run: bun verify scripts/verify-cloud-discogs.ts
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { expectedMigration } from '../cloud/library';
import { createDiscogsClient, DiscogsError } from '../src/lib/server/sources/discogs/client';
import { discogsRelease, discogsReleaseMedia, discogsSearch } from '../src/lib/server/api/discogs';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Anything reaching for the real network fails the run.
globalThis.fetch = (async (input: unknown) => fail(`a real fetch to ${String(input)}`)) as unknown as typeof fetch;

// ---- The fake Discogs -------------------------------------------------------------------------
const TOKEN = 'fake-discogs-token';
interface Seen { method: string; url: string; auth: string | null; ua: string | null; signal: boolean }
const seen: Seen[] = [];
const release = {
  id: 123,
  formats: [{ name: 'Vinyl', qty: '2', text: 'Clear, 180g', descriptions: ['LP'] }],
  notes: '  Pressed at GZ.  ',
  identifiers: [{ type: 'Barcode', value: ' 0123 ', description: 'Text' }, { type: 'Matrix / Runout', value: 'ABC-1 A', description: ' ' }, { type: 'Other', value: '' }],
  images: [{ type: 'secondary', uri: 'https://i.discogs.test/b.jpg', uri150: 'https://i.discogs.test/b150.jpg', width: 600, height: 600 }, { type: 'primary', uri: 'https://i.discogs.test/a.jpg', width: 500, height: 500 }],
  videos: [{ uri: 'https://www.youtube.com/watch?v=abc123', title: 'Side A' }],
};
const search = {
  results: [
    { id: 2, type: 'release', title: 'Artist (2) - Later', year: '2004', format: ['Vinyl', 'LP'], formats: [{ name: 'Vinyl', descriptions: ['LP'] }], label: ['Lbl'], catno: ' CAT1 ', master_id: 9, thumb: 't', cover_image: 'c' },
    { id: 3, type: 'master', title: 'Artist - Master', format: ['Vinyl'] },
    { id: 4, type: 'release', title: 'Artist - CD', format: ['CD'] },
    { id: 1, type: 'release', title: 'Artist - Earlier', year: '1999', format: ['Vinyl', '12"'], master_id: 0 },
  ],
};
const fakeFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(String(input));
  const headers = new Headers(init.headers);
  const method = init.method ?? 'GET';
  seen.push({ method, url: url.pathname + url.search, auth: headers.get('authorization'), ua: headers.get('user-agent'), signal: init.signal instanceof AbortSignal });
  const ok = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'X-Discogs-Ratelimit-Remaining': '42' } });
  const p = url.pathname;
  if (p === '/oauth/identity') return headers.get('authorization') === 'Discogs token=broken-identity' ? new Response('down', { status: 500 }) : ok({ username: 'tester' });
  if (p === '/database/search') return ok(search);
  if (p === '/releases/123' || p === '/releases/124') return ok(release);
  if (p === '/releases/429') return new Response('slow down', { status: 429, headers: { 'Retry-After': '17' } });
  if (p === '/releases/401') return new Response('no', { status: 401 });
  if (p === '/releases/500') return new Response('boom', { status: 500 });
  let g: RegExpMatchArray | null;
  if (method === 'POST' && (g = p.match(/^\/users\/tester\/collection\/folders\/1\/releases\/(\d+)$/))) {
    if (g[1] === '401') return new Response('no', { status: 401 });
    if (g[1] === '429') return new Response('slow', { status: 429, headers: { 'Retry-After': '5' } });
    return ok({ instance_id: 555 }, 201);
  }
  if (method === 'DELETE' && (g = p.match(/^\/users\/tester\/collection\/folders\/1\/releases\/(\d+)\/instances\/(\d+)$/))) {
    if (g[1] === '500') return new Response('broken', { status: 500 });
    return ok(null, 204);
  }
  return new Response('nope', { status: 404 });
}) as typeof fetch;

// ---- The client -------------------------------------------------------------------------------
const client = createDiscogsClient({ authorization: () => `Discogs token=${TOKEN}`, fetch: fakeFetch, userAgent: 'booth-test/1' });
assert(client.rateRemaining() === null, 'no rate known before a request');
assert(same(await client.get('/oauth/identity'), { username: 'tester' }), 'get answers the JSON');
const first = seen.at(-1)!;
assert(first.url === '/oauth/identity' && first.auth === `Discogs token=${TOKEN}` && first.ua === 'booth-test/1' && first.signal, `token, user agent and a deadline: ${JSON.stringify(first)}`);
assert(client.rateRemaining() === 42, 'the rate limit is tracked');
async function thrown(p: Promise<unknown>): Promise<DiscogsError> {
  try { await p; } catch (e) { if (e instanceof DiscogsError) return e; throw e; }
  fail('expected a DiscogsError');
}
const e401 = await thrown(client.get('/releases/401'));
assert(e401.status === 401 && e401.payload.error === 'invalid_token', 'a 401 is invalid_token');
const e429 = await thrown(client.get('/releases/429'));
assert(e429.status === 429 && e429.payload.error === 'rate_limited' && e429.payload.retryAfter === 17, 'a 429 carries retryAfter');
const e404 = await thrown(client.get('/releases/9'));
assert(e404.status === 404 && e404.payload.error === 'not_found', 'a 404 is not_found');
const e500 = await thrown(client.get('/releases/500'));
assert(e500.status === 500 && e500.payload.error === 'discogs_error' && e500.message === 'Discogs 500: boom', 'other failures are discogs_error');
assert(same(await client.post('/users/tester/collection/folders/1/releases/7'), { instance_id: 555 }) && seen.at(-1)!.method === 'POST', 'post');
assert((await client.del('/users/tester/collection/folders/1/releases/7/instances/1')) === null && seen.at(-1)!.method === 'DELETE', 'delete answers null on 204');

// ---- The cloud, with a library holding one Discogs-linked release ------------------------------
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const migration = expectedMigration(migrationsDir);
const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const base = 'http://cloud.test';
type Cloud = ReturnType<typeof createCloud>;
async function callOn(c: Cloud, method: string, path: string, opts: { token?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await c.fetch(new Request(base + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body }));
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data, headers: res.headers };
}
async function startCloud(discogsToken?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-discogs-'));
  const cloud = createCloud({ dataDir, migrationsDir, setupSecret: SECRET, discogsToken, discogsFetch: fakeFetch });
  const desktop = (await callOn(cloud, 'POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } })).data.token as string;
  const code = (await callOn(cloud, 'POST', '/api/cloud/v1/pair', { token: desktop })).data.code;
  const phone = (await callOn(cloud, 'POST', '/api/cloud/v1/pair/claim', { json: { code, deviceName: 'iPhone', returnToken: true } })).data.token as string;
  const desk = makeFixture();
  desk.db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('release', ?, 'discogs', '123', 'test')`).run(desk.release);
  desk.db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('release', ?, 'discogs', 'instanceIds', '[999]')`).run(desk.release);
  // A second linked release with no instance ids known.
  desk.db.prepare(`INSERT INTO release (id, title, artist_id) SELECT 'R2', 'Two', artist_id FROM release WHERE id = ?`).run(desk.release);
  desk.db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('release', 'R2', 'discogs', '124', 'test')`).run();
  // A third whose Discogs remove fails.
  desk.db.prepare(`INSERT INTO release (id, title, artist_id) SELECT 'R3', 'Three', artist_id FROM release WHERE id = ?`).run(desk.release);
  desk.db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('release', 'R3', 'discogs', '500', 'test')`).run();
  desk.db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('release', 'R3', 'discogs', 'instanceIds', '[31]')`).run();
  const snap = join(dataDir, 'desk.db');
  desk.db.exec(`VACUUM INTO '${snap}'`);
  const up = await callOn(cloud, 'PUT', '/api/cloud/v1/snapshot', { token: desktop, body: Bun.gzipSync(readFileSync(snap)), headers: { 'booth-migration': migration, 'booth-edits-through': '0' } });
  assert(up.status === 200, `snapshot: ${up.status}`);
  return { cloud, desktop, phone, desk };
}

const { cloud, desktop, phone, desk } = await startCloud(TOKEN);
const call = (method: string, path: string, opts: Parameters<typeof callOn>[3] = {}) => callOn(cloud, method, path, { token: phone, ...opts });
const edits = async () => (await callOn(cloud, 'GET', '/api/cloud/v1/edits?after=0', { token: desktop })).data.entries as { origin: string; body: any }[];
const changes: { kind: string; device?: string }[] = [];
cloud.events.addEventListener('change', (e) => changes.push((e as CustomEvent).detail));

// Reads: the cloud answers what the shared handlers answer for the same Discogs data.
const shared = createDiscogsClient({ authorization: () => `Discogs token=${TOKEN}`, fetch: fakeFetch, userAgent: 'booth-test/1' });
const searchUrl = new URL('http://x/api/discogs/search?q=artist');
const want = await discogsSearch(shared, searchUrl);
assert(want.status === 200 && same((want.body as any).results.map((r: any) => r.id), [1, 2]), `search keeps vinyl releases, oldest first: ${JSON.stringify(want.body)}`);
const hit = (want.body as any).results[1];
assert(hit.artist === 'Artist' && hit.title === 'Later' && hit.catno === 'CAT1' && hit.format === 'Vinyl, LP' && hit.masterId === 9 && hit.label === 'Lbl', `search hit shape: ${JSON.stringify(hit)}`);
const before = seen.length;
const got = await call('GET', '/api/discogs/search?q=artist');
assert(got.status === 200 && same(got.data, want.body), `cloud search answers like the shared handler: ${JSON.stringify(got.data)}`);
const sreq = seen.slice(before);
assert(sreq.length === 1 && sreq[0].url === '/database/search?q=artist&type=release&per_page=100' && sreq[0].auth === `Discogs token=${TOKEN}` && /^booth\//.test(sreq[0].ua ?? ''), `the cloud's search request: ${JSON.stringify(sreq)}`);
assert(same((await call('GET', '/api/discogs/search?q=%20')).data, { results: [] }), 'an empty query answers no results');

const wantRel = await discogsRelease(shared, '123');
assert(wantRel.status === 200 && same(wantRel.body, {
  formatText: 'Clear, 180g', notes: 'Pressed at GZ.',
  identifiers: [{ type: 'Barcode', value: '0123', description: 'Text' }, { type: 'Matrix / Runout', value: 'ABC-1 A', description: null }],
  rateRemaining: 42,
}), `release extras: ${JSON.stringify(wantRel.body)}`);
assert(same((await call('GET', '/api/discogs/releases/123')).data, wantRel.body), 'cloud release detail answers like the shared handler');
const cachedBefore = seen.length;
const cached = await call('GET', '/api/discogs/releases/123');
assert(seen.length === cachedBefore && cached.data.rateRemaining === null && cached.data.formatText === 'Clear, 180g', 'a repeat comes from the cache');

const wantMedia = await discogsReleaseMedia(shared, desk.db, desk.release);
assert(wantMedia.status === 200 && (wantMedia.body as any).images[0].primary === true && (wantMedia.body as any).videos[0].youtubeId === 'abc123', `media: ${JSON.stringify(wantMedia.body)}`);
assert(same((await call('GET', `/api/sources/discogs/releases/${desk.release}/media`)).data, wantMedia.body), 'cloud media answers like the shared handler');
assert(same((await call('GET', '/api/sources/discogs/releases/NOPE/media')).data, { images: [], videos: [] }), 'an unlinked release has no media');

// Errors pass through with the desktop's codes and shapes.
const nf = await call('GET', '/api/discogs/releases/9');
assert(nf.status === 404 && same(nf.data, { error: 'not_found' }), `release 404: ${JSON.stringify(nf.data)}`);
const rl = await call('GET', '/api/discogs/releases/429');
assert(rl.status === 429 && same(rl.data, { error: 'rate_limited', retryAfter: 17 }) && rl.headers.get('retry-after') === '17', `release 429 with Retry-After: ${JSON.stringify(rl.data)}`);
const sharedRl = await discogsRelease(shared, '429');
assert(same(sharedRl.body, rl.data) && sharedRl.status === 429, 'the shared handler gives the same 429');
const bad = await call('GET', '/api/discogs/releases/401');
assert(bad.status === 401 && bad.data.error === 'invalid_token', 'a rejected token passes through');

// ---- Add ----------------------------------------------------------------------------------------
const addBody = { releaseId: 777, title: 'New', artist: 'Someone', year: 2001, country: 'UK', label: 'L', catno: 'C', thumbUrl: null, coverUrl: null };
let mark = seen.length;
const added = await call('POST', '/api/discogs/collection/add', { json: addBody });
assert(added.status === 200 && same(added.data, { releaseId: 777, instanceId: 555 }), `add answers like the desktop: ${added.status} ${JSON.stringify(added.data)}`);
const addReqs = seen.slice(mark).map((s) => `${s.method} ${s.url}`);
assert(same(addReqs, ['GET /oauth/identity', 'POST /users/tester/collection/folders/1/releases/777']), `add's requests: ${addReqs}`);
let log = await edits();
assert(log.length === 1 && log[0].origin === 'phone' && same(log[0].body, { type: 'discogs.changed', discogsReleaseId: 777, change: 'add' }), `add logs discogs.changed from the phone: ${JSON.stringify(log)}`);
const phoneId = (await call('GET', '/api/cloud/v1/status')).data.deviceId;
assert(changes.some((c) => c.kind === 'edit' && c.device === phoneId), 'the edit is announced with the phone as its device');
mark = seen.length;
await call('POST', '/api/discogs/collection/add', { json: { ...addBody, releaseId: 778 } });
assert(!seen.slice(mark).some((s) => s.url === '/oauth/identity'), 'the username is cached');
assert((await edits()).length === 2, 'the second add is logged too');

const addFail = await call('POST', '/api/discogs/collection/add', { json: { ...addBody, releaseId: 401 } });
assert(addFail.status === 401 && addFail.data.error === 'invalid_token', `a Discogs failure passes through: ${JSON.stringify(addFail.data)}`);
const addRl = await call('POST', '/api/discogs/collection/add', { json: { ...addBody, releaseId: 429 } });
assert(addRl.status === 429 && addRl.headers.get('retry-after') === '5' && addRl.data.retryAfter === 5, 'an add rate limit carries Retry-After');
assert((await edits()).length === 2, 'nothing is logged when Discogs fails');
assert((await call('POST', '/api/discogs/collection/add', { json: { releaseId: '5', title: 'x', artist: 'y' } })).status === 400, 'releaseId must be a number');
assert((await call('POST', '/api/discogs/collection/add', { json: { releaseId: 5 } })).status === 400, 'title and artist required');
assert((await call('POST', '/api/discogs/collection/add', { body: 'not json', headers: { 'content-type': 'application/json' } })).status === 400, 'bad JSON 400');

// ---- Remove -------------------------------------------------------------------------------------
mark = seen.length;
const removed = await call('DELETE', '/api/discogs/collection/remove', { json: { releaseId: 123 } });
assert(removed.status === 200 && same(removed.data, { ok: true }), `remove answers like the desktop: ${JSON.stringify(removed.data)}`);
assert(same(seen.slice(mark).map((s) => `${s.method} ${s.url}`), ['DELETE /users/tester/collection/folders/1/releases/123/instances/999']), `remove uses the library's instance id: ${JSON.stringify(seen.slice(mark))}`);
log = await edits();
assert(log.length === 3 && log[2].origin === 'phone' && same(log[2].body, { type: 'discogs.changed', discogsReleaseId: 123, change: 'remove' }), 'remove logs discogs.changed');
assert((await call('GET', `/api/library/releases/${desk.release}`)).status === 200, 'the cloud writes no library rows: the release stays until the Mac syncs');

// Undo of an add made from the phone: the instance id comes with the request; the cloud copy doesn't have the release yet.
mark = seen.length;
const undo = await call('DELETE', '/api/discogs/collection/remove', { json: { releaseId: 777, instanceId: 555 } });
assert(undo.status === 200 && seen.slice(mark).some((s) => s.url === '/users/tester/collection/folders/1/releases/777/instances/555'), 'an undo with a known instance id needs no library row');
assert((await edits()).length === 4, 'the undo is logged');

const unknown = await call('DELETE', '/api/discogs/collection/remove', { json: { releaseId: 5555 } });
assert(unknown.status === 404 && unknown.data.message === 'release not in local DB', `unknown release 404: ${JSON.stringify(unknown.data)}`);
const noInstance = await call('DELETE', '/api/discogs/collection/remove', { json: { releaseId: 124 } });
assert(noInstance.status === 409 && /instance_id/.test(noInstance.data.message), `no instance id 409: ${JSON.stringify(noInstance.data)}`);
const broken = await call('DELETE', '/api/discogs/collection/remove', { json: { releaseId: 500 } });
assert(broken.status === 503 && broken.data.error === 'discogs_remove_unavailable', `Discogs's broken remove maps to 503: ${JSON.stringify(broken.data)}`);
assert((await call('DELETE', '/api/discogs/collection/remove', { json: {} })).status === 400, 'releaseId required');
// Ids from the internet must be positive safe integers.
for (const id of [0, -1, 1.5, 2 ** 60]) {
  const a = await call('POST', '/api/discogs/collection/add', { json: { ...addBody, releaseId: id } });
  assert(a.status === 400 && a.data.message === 'releaseId must be a positive integer', `add refuses releaseId ${id}: ${JSON.stringify(a.data)}`);
  const r = await call('DELETE', '/api/discogs/collection/remove', { json: { releaseId: id } });
  assert(r.status === 400, `remove refuses releaseId ${id}`);
  const i = await call('DELETE', '/api/discogs/collection/remove', { json: { releaseId: 123, instanceId: id } });
  assert(i.status === 400 && i.data.message === 'instanceId must be a positive integer', `remove refuses instanceId ${id}: ${JSON.stringify(i.data)}`);
}
assert((await edits()).length === 4, 'failed removes log nothing');
cloud.close();

// ---- Who-am-I failing is an ordinary Discogs failure, not the broken remove ---------------------
const noIdentity = await startCloud('broken-identity');
const ni = await callOn(noIdentity.cloud, 'DELETE', '/api/discogs/collection/remove', { token: noIdentity.phone, json: { releaseId: 123 } });
assert(ni.status === 500 && ni.data.error === 'discogs_error', `a failed username lookup on remove passes through: ${ni.status} ${JSON.stringify(ni.data)}`);
assert((await callOn(noIdentity.cloud, 'GET', '/api/cloud/v1/edits?after=0', { token: noIdentity.desktop })).data.entries.length === 0, 'and logs nothing');
noIdentity.cloud.close();

// ---- No token: every Discogs route needs the Mac ------------------------------------------------
const bare = await startCloud(undefined);
mark = seen.length;
for (const [method, path, json] of [
  ['GET', '/api/discogs/search?q=x'], ['GET', '/api/discogs/releases/123'], ['GET', `/api/sources/discogs/releases/${bare.desk.release}/media`],
  ['POST', '/api/discogs/collection/add', addBody], ['DELETE', '/api/discogs/collection/remove', { releaseId: 123 }],
] as [string, string, unknown?][]) {
  const r = await callOn(bare.cloud, method, path, { token: bare.phone, json });
  assert(r.status === 409 && same(r.data, { error: 'needs_mac', message: "Discogs isn't set up on Booth Cloud yet." }), `${method} ${path} without a token: ${r.status} ${JSON.stringify(r.data)}`);
}
assert(seen.length === mark, 'no Discogs request without a token');
assert((await callOn(bare.cloud, 'GET', '/api/cloud/v1/edits?after=0', { token: bare.desktop })).data.entries.length === 0, 'nothing logged without a token');
bare.cloud.close();

console.log('OK: Discogs from the cloud answers like the desktop, logs discogs.changed only on success, and needs a token');
