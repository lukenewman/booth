/**
 * Booth Cloud over HTTP, in-process. Load-bearing:
 *  - setup → desktop token; pairing → phone token and cookie; unauthenticated requests get 401;
 *  - reads answer 503 before a snapshot, then answer like the desktop;
 *  - phone edit endpoints answer with the desktop's response shapes and log edits with origin 'phone';
 *  - desktop-only endpoints answer 409 needs_mac;
 *  - the desktop can pull edits after a cursor and acknowledge them; status counts what's waiting;
 *  - only the desktop can upload snapshots, art, pull edits, revoke devices or create pairing codes;
 *  - failed sign-in attempts are rate limited per address and overall; bodies are capped;
 *  - a short setup secret refuses to start.
 *
 * Run: bun verify scripts/verify-cloud-server.ts
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { editFailure } from '../cloud/editRoutes';
import { expectedMigration } from '../cloud/library';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const migration = expectedMigration(migrationsDir);
const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-http-'));
const cloud = createCloud({ dataDir, migrationsDir, setupSecret: SECRET });
const base = 'http://cloud.test';
type Cloud = ReturnType<typeof createCloud>;
async function callOn(c: Cloud, method: string, path: string, opts: { token?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await c.fetch(new Request(base + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body }));
  const text = await res.text();
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data: data as any, headers: res.headers };
}
const call = (method: string, path: string, opts: Parameters<typeof callOn>[3] = {}) => callOn(cloud, method, path, opts);

// A short setup secret is a misconfiguration: refuse to start.
let threw = false;
try { createCloud({ dataDir: mkdtempSync(join(tmpdir(), 'booth-cloud-short-')), migrationsDir, setupSecret: 'short' }); } catch { threw = true; }
assert(threw, 'a setup secret under 32 characters refuses to start');

assert((await call('POST', '/api/cloud/v1/setup', { json: { secret: 'wrong', deviceName: 'Mac' } })).status === 403, 'wrong setup secret 403');
const setup = await call('POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
assert(setup.status === 200 && setup.data.token && setup.data.recoveryCodes.length === 8, `setup: ${setup.status}`);
assert(setup.headers.get('booth-api') === '1', 'Booth-Api header');
assert((await call('POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } })).status === 409, 'setup only once');
const desktop = setup.data.token as string;
const noAuth = await call('GET', '/api/library/releases');
assert(noAuth.status === 401 && noAuth.data.error === 'signed_out' && noAuth.headers.get('booth-api') === '1', 'reads need a token');
assert((await call('GET', '/api/library/releases', { token: 'not-a-token' })).status === 401, 'a wrong token is signed out');

const pair = await call('POST', '/api/cloud/v1/pair', { token: desktop });
assert(pair.status === 200 && typeof pair.data.code === 'string' && pair.data.expiresAt, 'desktop creates a pairing code');
const claim = await call('POST', '/api/cloud/v1/pair/claim', { json: { code: pair.data.code, deviceName: 'iPhone' } });
const cookie = claim.headers.get('set-cookie') ?? '';
assert(claim.status === 200 && cookie.includes('booth_token=') && cookie.includes('HttpOnly') && cookie.includes('SameSite=Lax') && !cookie.includes('Secure'), 'claim sets an HttpOnly cookie');
const phone = claim.data.token as string;
assert((await call('POST', '/api/cloud/v1/pair', { token: phone })).status === 403, 'phones cannot create pairing codes');
const httpsPair = await call('POST', '/api/cloud/v1/pair', { token: desktop });
const httpsClaim = await cloud.fetch(new Request('https://cloud.test/api/cloud/v1/pair/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: httpsPair.data.code, deviceName: 'iPad' }) }));
assert(httpsClaim.headers.get('set-cookie')?.includes('; Secure'), 'the cookie is Secure over https');

// Devices: anyone lists; only the desktop revokes.
const devices = await call('GET', '/api/cloud/v1/devices', { token: phone });
assert(devices.status === 200 && devices.data.devices.length === 3, 'phones list devices');
const desktopId = devices.data.devices.find((d: { kind: string }) => d.kind === 'desktop').id;
const ipadId = devices.data.devices.find((d: { name: string }) => d.name === 'iPad').id;
assert((await call('DELETE', `/api/cloud/v1/devices/${desktopId}`, { token: phone })).status === 403, 'a phone cannot revoke the desktop');
assert((await call('DELETE', `/api/cloud/v1/devices/${ipadId}`, { token: desktop })).status === 200, 'the desktop revokes a device');
assert((await call('DELETE', `/api/cloud/v1/devices/${ipadId}`, { token: desktop })).status === 404, 'revoking twice is 404');

const waiting = await call('GET', '/api/library/releases', { token: phone });
assert(waiting.status === 503 && waiting.data.error === 'waiting_for_mac', 'reads wait for the first snapshot');
assert((await call('PUT', '/api/library/tracks/X/star', { token: phone })).status === 503, 'edits wait for the first snapshot');

// Snapshot from a desktop fixture.
const desk = makeFixture();
const snapPath = join(dataDir, 'desk.db');
desk.db.exec(`VACUUM INTO '${snapPath}'`);
const gz = Bun.gzipSync(readFileSync(snapPath));
assert((await call('PUT', '/api/cloud/v1/snapshot', { token: phone, body: gz, headers: { 'booth-migration': migration, 'booth-edits-through': '0' } })).status === 403, 'phones cannot upload snapshots');
const mismatch = await call('PUT', '/api/cloud/v1/snapshot', { token: desktop, body: gz, headers: { 'booth-migration': '000_old.sql', 'booth-edits-through': '0' } });
assert(mismatch.status === 409 && mismatch.data.error === 'version_mismatch' && mismatch.data.cloud === migration, 'version mismatch 409');
assert((await call('PUT', '/api/cloud/v1/snapshot', { token: desktop, body: gz, headers: { 'booth-migration': migration, 'booth-edits-through': 'x' } })).status === 400, 'bad edit marker 400');
const changes: unknown[] = [];
cloud.events.addEventListener('change', (e) => changes.push((e as CustomEvent).detail));
const up = await call('PUT', '/api/cloud/v1/snapshot', { token: desktop, body: gz, headers: { 'booth-migration': migration, 'booth-edits-through': '0' } });
assert(up.status === 200 && up.data.ok, `snapshot upload: ${up.status} ${JSON.stringify(up.data)}`);
assert(changes.some((c) => (c as { kind: string }).kind === 'snapshot'), 'a snapshot is announced');

const list = await call('GET', '/api/library/releases?limit=5', { token: phone });
assert(list.status === 200 && list.data.items.length === 1, 'reads answer after the snapshot');
assert((await call('GET', '/api/library/releases/NOPE', { token: phone })).status === 404, 'detail 404');
const viaCookie = await cloud.fetch(new Request(`${base}/api/library/releases`, { headers: { cookie: `other=1; booth_token=${encodeURIComponent(phone)}` } }));
assert(viaCookie.status === 200, 'the cookie signs in');

// Phone edits through the desktop's paths and response shapes.
const star = await call('PUT', `/api/library/tracks/${desk.tracks[0]}/star`, { token: phone });
assert(star.status === 200 && typeof star.data.starredAt === 'string', `star answers like the desktop: ${JSON.stringify(star.data)}`);
assert(changes.some((c) => (c as { kind: string; id?: number }).kind === 'edit' && typeof (c as { id?: number }).id === 'number'), 'an edit is announced');
const pl = await call('POST', '/api/playlists', { token: phone, json: { name: 'From phone' } });
assert(pl.status === 201 && pl.data.id && pl.data.name === 'From phone', 'create playlist answers 201 with the playlist');
const add = await call('POST', `/api/playlists/${pl.data.id}/tracks`, { token: phone, json: { trackId: desk.tracks[1] } });
assert(add.status === 200 && add.data.added === true && add.data.trackCount === 1, `add track answers like the desktop: ${JSON.stringify(add.data)}`);
assert((await call('PUT', '/api/library/tracks/NOPE/star', { token: phone })).status === 404, 'missing target 404');
assert((await call('POST', `/api/playlists/${pl.data.id}/tracks`, { token: phone, json: {} })).status === 400, 'bad body 400');
assert((await call('PUT', `/api/library/tracks/${desk.tracks[0]}/bpm`, { token: phone, json: { bpm: 1000 } })).status === 400, 'bpm out of range 400');
assert((await call('PUT', '/api/genres/styles/House/color', { token: phone, json: { slot: -1 } })).status === 400, 'an invalid edit body is 400');
const smart = await call('POST', '/api/playlists', { token: phone, json: { name: 'Smart', rule: { starred: true } } });
assert(smart.status === 201, `smart playlist created: ${JSON.stringify(smart.data)}`);
const smartAdd = await call('POST', `/api/playlists/${smart.data.id}/tracks`, { token: phone, json: { trackId: desk.tracks[1] } });
assert(smartAdd.status === 409, `a refusal keeps its code: ${smartAdd.status} ${JSON.stringify(smartAdd.data)}`);
const patch = await call('PATCH', `/api/playlists/${pl.data.id}`, { token: phone, json: { name: 'Renamed', vinylOnly: true } });
assert(patch.status === 200 && patch.data.name === 'Renamed' && patch.data.vinylOnly === true, `patch answers like the desktop: ${JSON.stringify(patch.data)}`);
const rawSmart = await call('POST', '/api/cloud/v1/edits', { token: phone, json: { entries: [{ at: new Date().toISOString(), body: { type: 'section.add', playlistId: smart.data.id, sectionId: 'S1', name: 'x' } }] } });
assert(rawSmart.data.results[0].status === 'refused' && rawSmart.data.results[0].code === 409, `an applier refusal carries its code: ${JSON.stringify(rawSmart.data)}`);
{
  const plan = { kind: 'edits' as const, bodies: [], respond: () => ({ status: 200, body: null }) };
  const st = (status: string, extra: object = {}) => editFailure(plan, [{ status, reason: 'why', ...extra }])?.status;
  assert(st('invalid') === 400 && st('missing') === 404 && st('refused') === 400 && st('refused', { code: 409 }) === 409 && st('failed') === 500 && st('applied') === undefined && st('stale') === undefined, 'apply statuses map to the desktop\'s answers');
  assert(JSON.stringify(editFailure(plan, [{ status: 'failed', reason: 'boom' }])?.body) === '{"message":"boom"}', 'a failure answers { message }');
  assert(editFailure({ ...plan, missingStatus: 400 }, [{ status: 'missing' }])?.status === 400, 'a route may answer missing differently');
}
assert((await call('PUT', `/api/library/tracks/${desk.tracks[0]}/name`, { token: phone, json: { title: 'x' } })).data.error === 'needs_mac', 'rename needs the Mac');
assert((await call('POST', `/api/playlists/${pl.data.id}/copy`, { token: phone, json: {} })).status === 409, 'copy needs the Mac');
assert((await call('POST', '/api/sources/local/sync', { token: phone })).data.error === 'needs_mac', 'sync needs the Mac');
assert((await call('GET', '/api/stream/abc', { token: phone })).data.error === 'needs_mac', 'streaming needs the Mac, even a GET');
assert((await call('GET', '/api/recordings/sessions', { token: phone })).status === 409, 'recordings need the Mac');
assert((await call('GET', '/api/nothing-here', { token: phone })).status === 404, 'unknown api path 404');
assert((await call('POST', '/api/nothing-here', { token: phone, json: {} })).status === 404, 'unknown api write 404');

// The desktop pulls, acknowledges, and status reflects it.
const pulled = await call('GET', '/api/cloud/v1/edits?after=0', { token: desktop });
assert(pulled.data.entries.length >= 3 && pulled.data.entries.every((e: { origin: string }) => e.origin === 'phone'), 'desktop pulls phone edits');
let status = await call('GET', '/api/cloud/v1/status', { token: phone });
assert(status.data.waitingForMac === pulled.data.entries.length && status.data.migration === migration && status.data.latestEditId === pulled.data.latest, `waiting count: ${JSON.stringify(status.data)}`);
assert((await call('GET', '/api/cloud/v1/edits?after=-1', { token: desktop })).status === 400, 'negative cursor 400');
assert((await call('GET', '/api/cloud/v1/edits?after=1.5', { token: desktop })).status === 400, 'fractional cursor 400');
assert((await call('GET', '/api/cloud/v1/edits?after=abc', { token: desktop })).status === 400, 'non-numeric cursor 400');
const later = await call('GET', `/api/cloud/v1/edits?after=${pulled.data.latest}`, { token: desktop });
assert(later.status === 200 && later.data.entries.length === 0, 'nothing after the latest');
assert((await call('POST', '/api/cloud/v1/edits/ack', { token: desktop, json: { through: 'x' } })).status === 400, 'ack needs a number');
assert((await call('POST', '/api/cloud/v1/edits/ack', { token: phone, json: { through: pulled.data.latest } })).status === 403, 'phones cannot acknowledge');
await call('POST', '/api/cloud/v1/edits/ack', { token: desktop, json: { through: pulled.data.latest } });
status = await call('GET', '/api/cloud/v1/status', { token: phone });
assert(status.data.waitingForMac === 0 && typeof status.data.desktopAckAt === 'string', 'nothing waiting after the ack');
assert((await call('GET', '/api/cloud/v1/edits?after=0', { token: phone })).status === 403, 'phones cannot pull the log');

// Raw edits from a device, and their limits.
const raw = await call('POST', '/api/cloud/v1/edits', { token: desktop, json: { entries: [{ at: new Date().toISOString(), body: { type: 'track.star', trackId: desk.tracks[2], starred: true } }, { at: 'x', body: {} }] } });
assert(raw.status === 200 && raw.data.results[0].status === 'applied' && raw.data.results[1].status === 'invalid', `raw edits: ${JSON.stringify(raw.data)}`);
status = await call('GET', '/api/cloud/v1/status', { token: phone });
assert(status.data.waitingForMac === 0, 'the desktop\'s own edits do not wait for the Mac');
const many = Array.from({ length: 501 }, () => ({ at: new Date().toISOString(), body: { type: 'track.star', trackId: desk.tracks[2], starred: true } }));
assert((await call('POST', '/api/cloud/v1/edits', { token: desktop, json: { entries: many } })).status === 413, 'more than 500 entries 413');
assert((await call('POST', '/api/cloud/v1/edits', { token: desktop, json: { nope: 1 } })).status === 400, 'entries required');
const huge = await call('POST', '/api/playlists', { token: phone, body: JSON.stringify({ name: 'x'.repeat(1024 * 1024 + 10) }), headers: { 'content-type': 'application/json' } });
assert(huge.status === 413, `a JSON body over 1 MiB is 413: ${huge.status}`);

// Art.
const check = await call('POST', '/api/cloud/v1/artwork/check', { token: desktop, json: { files: [{ name: 'a.jpg', size: 3, mtimeMs: 1 }, { name: '../x', size: 1, mtimeMs: 1 }] } });
assert(JSON.stringify(check.data.missing) === '["a.jpg"]', 'art missing');
assert((await call('PUT', '/api/cloud/v1/artwork/a.jpg', { token: phone, body: new Uint8Array([1, 2, 3]), headers: { 'booth-mtime': '1' } })).status === 403, 'phones cannot upload art');
await call('PUT', '/api/cloud/v1/artwork/a.jpg', { token: desktop, body: new Uint8Array([1, 2, 3]), headers: { 'booth-mtime': '1' } });
assert((await call('POST', '/api/cloud/v1/artwork/check', { token: desktop, json: { files: [{ name: 'a.jpg', size: 3, mtimeMs: 1 }] } })).data.missing.length === 0, 'art present after upload');
const art = await call('GET', '/api/artwork/a.jpg', { token: phone });
assert(art.status === 200 && art.headers.get('content-type') === 'image/jpeg', 'art served');
const artByCookie = await cloud.fetch(new Request(`${base}/api/artwork/a.jpg`, { headers: { cookie: `booth_token=${encodeURIComponent(phone)}` } }));
assert(artByCookie.status === 200, 'art served by cookie');
assert((await call('GET', '/api/artwork/a.jpg')).status === 401, 'art needs sign-in');
assert((await call('PUT', '/api/cloud/v1/artwork/..%2Fx', { token: desktop, body: new Uint8Array([1]) })).status === 400, 'art name traversal refused');
assert((await call('PUT', '/api/cloud/v1/artwork/%E0%A4%A', { token: desktop, body: new Uint8Array([1]) })).status === 400, 'malformed art name refused');
assert((await call('GET', '/api/artwork/..%2Fcloud.db', { token: phone })).status === 400, 'art read traversal refused');
const bigArt = await call('PUT', '/api/cloud/v1/artwork/big.jpg', { token: desktop, body: new Uint8Array(20 * 1024 * 1024 + 1) });
assert(bigArt.status === 413, `art over 20 MiB is 413: ${bigArt.status}`);
assert((await call('POST', '/api/cloud/v1/artwork/check', { token: desktop, json: { files: [{ name: 'big.jpg', size: 1, mtimeMs: 1 }] } })).data.missing.length === 1, 'refused art is not kept');

// Static files: none configured → 404.
assert((await call('GET', '/')).status === 404, 'no public dir → 404');

// Events stream: a change arrives as an SSE event.
const ctl = new AbortController();
const ev = await cloud.fetch(new Request(`${base}/api/cloud/v1/events`, { headers: { authorization: `Bearer ${phone}` }, signal: ctl.signal }));
assert(ev.status === 200 && ev.headers.get('content-type') === 'text/event-stream', 'events stream opens');
const reader = ev.body!.getReader();
await call('DELETE', `/api/library/tracks/${desk.tracks[0]}/star`, { token: phone });
const chunk = new TextDecoder().decode((await reader.read()).value);
assert(chunk.startsWith('event: change\ndata: ') && chunk.includes('"kind":"edit"'), `event: ${chunk}`);
ctl.abort();
await reader.cancel().catch(() => {});

cloud.close();

// Rate limiting failed sign-in attempts, on a cloud with its own clock.
let clock = Date.parse('2026-11-19T12:00:00.000Z');
const rlDir = mkdtempSync(join(tmpdir(), 'booth-cloud-rl-'));
const rl = createCloud({ dataDir: rlDir, migrationsDir, setupSecret: SECRET, now: () => new Date(clock) });
const from = (ip: string) => ({ 'fly-client-ip': ip });
const rlSetup = await callOn(rl, 'POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
const rlDesktop = rlSetup.data.token as string;
for (let i = 0; i < 10; i++) {
  const r = await callOn(rl, 'POST', '/api/cloud/v1/pair/claim', { json: { code: 'WRONG' + i, deviceName: 'x' }, headers: from('10.0.0.1') });
  assert(r.status === 403, `bad claim ${i} is 403`);
}
const goodCode = (await callOn(rl, 'POST', '/api/cloud/v1/pair', { token: rlDesktop })).data.code;
const limited = await callOn(rl, 'POST', '/api/cloud/v1/pair/claim', { json: { code: goodCode, deviceName: 'x' }, headers: from('10.0.0.1') });
assert(limited.status === 429 && limited.data.error === 'too_many_attempts', 'the 11th attempt from one address is 429, even with a good code');
const xff = await callOn(rl, 'POST', '/api/cloud/v1/pair/claim', { json: { code: 'nope', deviceName: 'x' }, headers: { 'x-forwarded-for': '10.0.0.1, 1.2.3.4' } });
assert(xff.status === 429, 'x-forwarded-for\'s first value is the address');
assert((await callOn(rl, 'POST', '/api/cloud/v1/pair/claim', { json: { code: 'nope', deviceName: 'x' }, headers: from('10.0.0.2') })).status === 403, 'another address is not limited');
// 11 failures so far; 49 more from fresh addresses fill the route's overall cap of 60.
for (let i = 0; i < 49; i++) await callOn(rl, 'POST', '/api/cloud/v1/pair/claim', { json: { code: 'nope', deviceName: 'x' }, headers: from(`10.1.0.${i}`) });
assert((await callOn(rl, 'POST', '/api/cloud/v1/pair/claim', { json: { code: 'nope', deviceName: 'x' }, headers: from('10.2.0.1') })).status === 429, 'the overall cap limits every address');
assert((await callOn(rl, 'POST', '/api/cloud/v1/recover', { json: { code: 'nope', deviceName: 'x' }, headers: from('10.2.0.1') })).status === 403, 'each route has its own cap');
clock += 61_000;
const afterWait = await callOn(rl, 'POST', '/api/cloud/v1/pair/claim', { json: { code: goodCode, deviceName: 'x' }, headers: from('10.0.0.1') });
assert(afterWait.status === 200, `a minute later the address may try again: ${afterWait.status}`);
for (let i = 0; i < 10; i++) await callOn(rl, 'POST', '/api/cloud/v1/recover', { json: { code: 'nope', deviceName: 'x' }, headers: from('10.3.0.1') });
assert((await callOn(rl, 'POST', '/api/cloud/v1/recover', { json: { code: rlSetup.data.recoveryCodes[0], deviceName: 'x' }, headers: from('10.3.0.1') })).status === 429, 'recover is rate limited');
for (let i = 0; i < 10; i++) await callOn(rl, 'POST', '/api/cloud/v1/setup', { json: { secret: 'wrong', deviceName: 'x' }, headers: from('10.4.0.1') });
assert((await callOn(rl, 'POST', '/api/cloud/v1/setup', { json: { secret: 'wrong', deviceName: 'x' }, headers: from('10.4.0.1') })).status === 429, 'setup is rate limited');
rl.close();

console.log('OK: Booth Cloud answers the phone like the desktop and keeps sync endpoints to the Mac');
