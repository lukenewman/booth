/**
 * Booth Cloud's backup routes against the local B2 stand-in. Load-bearing:
 *  - without storage the backup routes answer 503; phones get 403; a name outside the rules is 400;
 *  - single and multipart uploads go straight to storage through short-lived links, and only a
 *    complete whose size matches what landed makes a record (a second complete is still ok);
 *  - a part link that expired mid-upload can be asked for again;
 *  - download links only for held objects; the used-list arrives in pages;
 *  - the newest 10 snapshots are kept, with their logs; the audit drops records of lost objects;
 *  - recovery codes from the Mac replace the cloud's; a recovered Mac is detached (reads only) until
 *    "this is my Mac now", which signs the old desktop out; a code spent for its key copy works once;
 *  - nothing logged carries a token, a proof, a key copy or a link's signature.
 *
 * Run: bun verify scripts/verify-cloud-backup-routes.ts
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { createStorage } from '../cloud/storage';
import { startFakeS3 } from './fake-s3';
import { HEADER_SIZE, PART_PIECES, PIECE_SIZE, TAG_SIZE } from '../src/lib/cloudBackupProtocol';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

// Capture every console line from here on, to show nothing secret is logged.
const logged: string[] = [];
for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); if (k === 'error' && String(args[0]).startsWith('FAIL')) orig(...args); };
}
const report = (msg: string) => process.stdout.write(msg + '\n');

const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
let offsetMs = 0;
const creds = { accessKeyId: 'AKIAFAKEFAKEFAKE', secretAccessKey: 'fake-secret-not-real', bucket: 'booth-test', region: 'us-west-004' };
const fake = startFakeS3({ ...creds, now: () => new Date(Date.now() + offsetMs) });
const storage = createStorage({ endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: creds.secretAccessKey });
const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-backup-'));
// The cloud under test sees the bucket through this, so a test can hide keys from a listing.
const listing = { hide: null as string | null, empty: false };
const seen = {
  ...storage,
  async *list(prefix?: string) {
    if (listing.empty) return;
    for await (const o of storage.list(prefix)) if (o.key !== listing.hide) yield o;
  },
};
const cloud = createCloud({ dataDir, migrationsDir, setupSecret: SECRET, storage: seen });
const recordCount = () => {
  const db = new Database(join(dataDir, 'cloud.db'), { readonly: true });
  try { return (db.prepare(`SELECT COUNT(*) AS n FROM backup_object`).get() as { n: number }).n; } finally { db.close(); }
};
const bare = createCloud({ dataDir: mkdtempSync(join(tmpdir(), 'booth-cloud-nostore-')), migrationsDir, setupSecret: SECRET });
type Cloud = typeof cloud;

async function callOn(c: Cloud, method: string, path: string, opts: { token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await c.fetch(new Request('http://cloud.test/api/cloud/v1' + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined }));
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data };
}
const call = (method: string, path: string, opts: { token?: string; json?: unknown } = {}) => callOn(cloud, method, path, opts);
const bytes = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);
const name = (kind: string, c: string) => `${kind}/${c.repeat(64)}`;
const tokens: string[] = [];

try {
  // Setup on both clouds; a phone on the real one.
  const setup = await call('POST', '/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
  assert(setup.status === 200, 'setup');
  const mac = setup.data.token as string;
  tokens.push(mac);
  const setupCodes = setup.data.recoveryCodes as string[];
  const pair = await call('POST', '/pair', { token: mac });
  const claim = await call('POST', '/pair/claim', { json: { code: pair.data.code, deviceName: 'Phone', returnToken: true } });
  const phone = claim.data.token as string;
  tokens.push(phone);
  const bareSetup = await callOn(bare, 'POST', '/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
  const bareMac = bareSetup.data.token as string;

  // No storage, phones, bad names.
  const ns = await callOn(bare, 'POST', '/backup/exists', { token: bareMac, json: { names: [] } });
  assert(ns.status === 503 && ns.data.error === 'no_storage', `no storage → 503: ${ns.status}`);
  assert((await callOn(bare, 'GET', '/recovery', { token: bareMac })).status === 200, 'recovery routes work without storage');
  const ph = await call('POST', '/backup/exists', { token: phone, json: { names: [] } });
  assert(ph.status === 403 && ph.data.error === 'desktop_only', 'phone → 403');
  assert((await call('GET', '/recovery', { token: phone })).status === 403, 'phone → 403 on recovery');
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: ['../etc/passwd'] } })).status === 400, 'bad name → 400');
  assert((await call('POST', '/backup/upload', { token: mac, json: { name: 'a/' + 'G'.repeat(64), size: 10 } })).status === 400, 'uppercase hash → 400');
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: Array(1001).fill(name('a', '1')) } })).status === 400, 'more than 1,000 names → 400');
  assert((await call('POST', '/backup/nope', { token: mac, json: {} })).status === 404, 'unknown backup route → 404');

  // Single upload.
  const n1 = name('a', '1');
  const up1 = await call('POST', '/backup/upload', { token: mac, json: { name: n1, size: 1000 } });
  assert(up1.status === 200 && typeof up1.data.url === 'string' && up1.data.expiresAt, `single upload link: ${JSON.stringify(up1.data).slice(0, 80)}`);
  const ttl = Date.parse(up1.data.expiresAt) - Date.now();
  assert(ttl > 14 * 60_000 && ttl <= 15 * 60_000 + 1000, 'links last 15 minutes');
  assert((await fetch(up1.data.url, { method: 'PUT', body: bytes(1000) })).ok, 'PUT through the link');
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: [n1] } })).data.held.length === 0, 'not held before complete');
  const c1 = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n1, size: 1000 } });
  assert(c1.status === 200 && c1.data.ok, `complete: ${c1.status} ${JSON.stringify(c1.data)}`);
  assert(JSON.stringify((await call('POST', '/backup/exists', { token: mac, json: { names: [n1, name('a', '2')] } })).data.held) === JSON.stringify([n1]), 'held after complete');
  assert((await call('POST', '/backup/upload', { token: mac, json: { name: n1, size: 1000 } })).data.held === true, 'upload of a held object answers held');
  const c1b = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n1, size: 1000 } });
  assert(c1b.status === 200 && c1b.data.ok, 'a second complete is ok');
  assert(recordCount() === 1, 'still one record');
  const missing = await call('POST', '/backup/upload/complete', { token: mac, json: { name: name('a', '9'), size: 10 } });
  assert(missing.status === 409 && missing.data.error === 'missing', 'complete with nothing uploaded → 409 missing');

  // Declared size wrong.
  const n2 = name('t', '2');
  const up2 = await call('POST', '/backup/upload', { token: mac, json: { name: n2, size: 500 } });
  await fetch(up2.data.url, { method: 'PUT', body: bytes(499) });
  const bad = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n2, size: 500 } });
  assert(bad.status === 409 && bad.data.error === 'size_mismatch', 'size mismatch → 409');
  assert(!fake.objects.has(n2), 'the wrong-size object is deleted');
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: [n2] } })).data.held.length === 0, 'and not held');

  // Multipart, with an expired part link asked for again.
  const n3 = name('a', '3');
  const partSize = PART_PIECES * (PIECE_SIZE + TAG_SIZE);
  const part1 = bytes(partSize + HEADER_SIZE, 5);
  const part2 = bytes(1000, 6);
  const total = part1.byteLength + part2.byteLength;
  const mp = await call('POST', '/backup/upload', { token: mac, json: { name: n3, size: total } });
  assert(mp.status === 200 && typeof mp.data.uploadId === 'string' && mp.data.partSize === partSize, `multipart: ${JSON.stringify(mp.data)}`);
  const uploadId = mp.data.uploadId as string;
  assert((await call('POST', '/backup/upload/parts', { token: mac, json: { name: n3, uploadId, parts: [3] } })).status === 400, 'a part past the end → 400');
  assert((await call('POST', '/backup/upload/parts', { token: mac, json: { name: n3, uploadId: 'nope', parts: [1] } })).status === 404, 'unknown upload → 404');
  assert((await call('POST', '/backup/upload/parts', { token: mac, json: { name: n3, uploadId, parts: Array.from({ length: 33 }, (_, i) => i + 1) } })).status === 400, 'more than 32 parts at once → 400');
  const links = await call('POST', '/backup/upload/parts', { token: mac, json: { name: n3, uploadId, parts: [1, 2] } });
  assert(links.status === 200 && links.data.urls['1'] && links.data.urls['2'], 'part links');
  assert((await fetch(links.data.urls['1'], { method: 'PUT', body: part1 })).ok, 'part 1 uploaded');
  const st = await call('POST', '/backup/upload/status', { token: mac, json: { name: n3, uploadId } });
  assert(st.status === 200 && st.data.parts.length === 1 && st.data.parts[0].part === 1 && st.data.parts[0].size === part1.byteLength, `status lists part 1: ${JSON.stringify(st.data)}`);
  offsetMs = 16 * 60_000; // the laptop slept
  assert((await fetch(links.data.urls['2'], { method: 'PUT', body: part2 })).status === 403, 'the old part link has expired');
  offsetMs = 0;
  const again = await call('POST', '/backup/upload/parts', { token: mac, json: { name: n3, uploadId, parts: [2] } });
  offsetMs = 60_000; // a fresh link works for its own 15 minutes
  const p2 = await fetch(again.data.urls['2'], { method: 'PUT', body: part2 });
  offsetMs = 0;
  assert(p2.ok, 'a fresh link for the same part works');
  const parts = (await call('POST', '/backup/upload/status', { token: mac, json: { name: n3, uploadId } })).data.parts as { part: number; etag: string }[];
  const mc = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n3, size: total, uploadId, parts: parts.map((p) => ({ part: p.part, etag: p.etag })) } });
  assert(mc.status === 200 && mc.data.ok, `multipart complete: ${mc.status} ${JSON.stringify(mc.data)}`);
  assert(fake.objects.get(n3)?.byteLength === total, 'stored object has the declared size');
  assert((await call('POST', '/backup/upload/status', { token: mac, json: { name: n3, uploadId } })).status === 404, 'the upload session is gone after completing');
  const mc2 = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n3, size: total, uploadId, parts } });
  assert(mc2.status === 200 && mc2.data.ok && recordCount() === 2, 'a retried multipart complete is ok, one record');

  // Abort: ends the upload in storage and on record; an unknown one is fine.
  const nAb = name('a', 'e');
  const ab = await call('POST', '/backup/upload', { token: mac, json: { name: nAb, size: total } });
  const abId = ab.data.uploadId as string;
  assert(typeof abId === 'string' && fake.uploads.has(abId), 'an upload to abort');
  const abr = await call('POST', '/backup/upload/abort', { token: mac, json: { name: nAb, uploadId: abId } });
  assert(abr.status === 200 && abr.data.ok, `abort: ${abr.status}`);
  assert(!fake.uploads.has(abId), 'the part upload is gone from storage');
  const abs = await call('POST', '/backup/upload/status', { token: mac, json: { name: nAb, uploadId: abId } });
  assert(abs.status === 404 && abs.data.error === 'unknown_upload', 'and from the records');
  const abu = await call('POST', '/backup/upload/abort', { token: mac, json: { name: nAb, uploadId: 'nope' } });
  assert(abu.status === 200 && abu.data.ok, 'aborting an unknown upload is ok');

  // Download links.
  const dl = await call('POST', '/backup/download', { token: mac, json: { names: [n1, name('a', '8')] } });
  assert(dl.status === 200 && Object.keys(dl.data.urls).length === 1 && dl.data.urls[n1], 'download links only for held names');
  const ranged = await fetch(dl.data.urls[n1], { headers: { range: 'bytes=0-9' } });
  assert(ranged.status === 206 && (await ranged.arrayBuffer()).byteLength === 10, 'ranged GET through a download link');

  // Used-list in three pages of 5,000.
  const start = await call('POST', '/backup/used/start', { token: mac, json: {} });
  const listId = start.data.listId as string;
  assert(typeof listId === 'string', 'list started');
  for (let p = 0; p < 3; p++) {
    const page = Array.from({ length: 5000 }, (_, i) => `a/${(p * 5000 + i).toString(16).padStart(64, '0')}`);
    if (p === 0) page[0] = n3; // n1 left out
    const add = await call('POST', '/backup/used/add', { token: mac, json: { listId, names: page } });
    assert(add.status === 200 && add.data.ok, `page ${p} added: ${add.status}`);
  }
  assert((await call('POST', '/backup/used/add', { token: mac, json: { listId, names: Array(5001).fill(n1) } })).status === 400, 'more than 5,000 in a page → 400');
  assert((await call('POST', '/backup/used/add', { token: mac, json: { listId: 'nope', names: [n1] } })).status === 404, 'unknown list → 404');
  const finish = await call('POST', '/backup/used/finish', { token: mac, json: { listId } });
  assert(finish.status === 200 && finish.data.nowUnused === 1 && finish.data.backInUse === 0, `finish counts: ${JSON.stringify(finish.data)}`);
  assert((await call('POST', '/backup/used/finish', { token: mac, json: { listId } })).status === 404, 'a finished list is gone');

  // Snapshots: twelve, each with two logs; the newest ten stay.
  const ulid = (i: number) => '01JE' + i.toString().padStart(22, '0');
  async function put(n: string, size: number) {
    const u = await call('POST', '/backup/upload', { token: mac, json: { name: n, size } });
    await fetch(u.data.url, { method: 'PUT', body: bytes(size) });
    const c = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n, size } });
    assert(c.status === 200, `complete ${n}: ${c.status}`);
  }
  for (let i = 0; i < 12; i++) {
    await put(`log/${ulid(i)}-a`, 20);
    await put(`log/${ulid(i)}-p`, 20);
    await put(`db/${ulid(i)}`, 100);
  }
  const snaps = await call('GET', '/backup/snapshots', { token: mac });
  assert(snaps.status === 200 && snaps.data.snapshots.length === 10, `ten snapshots: ${snaps.data.snapshots?.length}`);
  assert(snaps.data.snapshots[0].name === `db/${ulid(11)}` && snaps.data.snapshots[0].size === 100 && snaps.data.snapshots[0].uploadedAt, 'newest first');
  assert(JSON.stringify(snaps.data.snapshots[0].logs.sort()) === JSON.stringify([`log/${ulid(11)}-a`, `log/${ulid(11)}-p`]), 'logs paired');
  const inFake = [...fake.objects.keys()];
  assert(inFake.filter((k) => k.startsWith('db/')).length === 10 && inFake.filter((k) => k.startsWith('log/')).length === 20, 'storage holds 10 snapshots and 20 logs');
  assert(!fake.objects.has(`db/${ulid(0)}`) && !fake.objects.has(`log/${ulid(1)}-a`), 'the oldest went, with their logs');

  // Audit: an object lost from storage.
  fake.objects.delete(n1);
  const audit = await call('POST', '/backup/audit', { token: mac, json: {} });
  assert(audit.status === 200 && audit.data.missing === 1 && audit.data.checked === 2 + 30, `audit: ${JSON.stringify(audit.data)}`);
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: [n1] } })).data.held.length === 0, 'a lost object is no longer held');

  // An audit never drops what's still there: a listing that missed a key, or an empty one.
  listing.hide = n3;
  const partial = await call('POST', '/backup/audit', { token: mac, json: {} });
  listing.hide = null;
  assert(partial.status === 200 && partial.data.missing === 0, `a key a listing missed is confirmed, not dropped: ${JSON.stringify(partial.data)}`);
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: [n3] } })).data.held.length === 1, 'still held');
  listing.empty = true;
  const empty = await call('POST', '/backup/audit', { token: mac, json: {} });
  listing.empty = false;
  assert(empty.status === 503 && empty.data.error === 'storage_empty', `an empty bucket with records is refused: ${empty.status}`);
  assert(recordCount() === 31, `nothing dropped: ${recordCount()}`);

  // A retried multipart complete after B2 already completed it records the object.
  const n5 = name('a', '5');
  const up5 = (await call('POST', '/backup/upload', { token: mac, json: { name: n5, size: total } })).data.uploadId as string;
  const l5 = (await call('POST', '/backup/upload/parts', { token: mac, json: { name: n5, uploadId: up5, parts: [1, 2] } })).data.urls;
  await fetch(l5['1'], { method: 'PUT', body: part1 });
  await fetch(l5['2'], { method: 'PUT', body: part2 });
  const parts5 = await storage.listParts(n5, up5);
  await storage.completeMultipart(n5, up5, parts5); // the first attempt reached B2, then the answer was lost
  const retry5 = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n5, size: total, uploadId: up5, parts: parts5 } });
  assert(retry5.status === 200 && retry5.data.ok, `retry after B2 completed: ${retry5.status} ${JSON.stringify(retry5.data)}`);
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: [n5] } })).data.held.length === 1, 'recorded');
  // And when the upload record is already gone too.
  const n6 = name('a', '6');
  const up6 = (await call('POST', '/backup/upload', { token: mac, json: { name: n6, size: total } })).data.uploadId as string;
  const l6 = (await call('POST', '/backup/upload/parts', { token: mac, json: { name: n6, uploadId: up6, parts: [1, 2] } })).data.urls;
  await fetch(l6['1'], { method: 'PUT', body: part1 });
  await fetch(l6['2'], { method: 'PUT', body: part2 });
  await storage.completeMultipart(n6, up6, await storage.listParts(n6, up6));
  const raw = new Database(join(dataDir, 'cloud.db'));
  raw.prepare(`DELETE FROM backup_upload WHERE upload_id = ?`).run(up6);
  raw.close();
  const retry6 = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n6, size: total, uploadId: up6 } });
  assert(retry6.status === 200 && retry6.data.ok, `retry with the upload record gone: ${retry6.status} ${JSON.stringify(retry6.data)}`);

  // A complete with the wrong size for a held object never deletes the good one.
  const wrong = await call('POST', '/backup/upload/complete', { token: mac, json: { name: n3, size: total + 1 } });
  assert(wrong.status === 409 && wrong.data.error === 'size_mismatch', `wrong size for a held object → 409: ${wrong.status}`);
  assert(fake.objects.get(n3)?.byteLength === total, 'the good object is still stored');
  assert((await call('POST', '/backup/exists', { token: mac, json: { names: [n3] } })).data.held.length === 1, 'and still held');

  // Backup state.
  assert(JSON.stringify((await call('GET', '/backup/state', { token: mac })).data) === JSON.stringify({ on: false, keyCheck: null, offSince: null }), 'state starts off');
  assert((await call('POST', '/backup/on', { token: mac, json: { keyCheck: 'xyz' } })).status === 400, 'key check must be 32 hex');
  assert((await call('POST', '/backup/on', { token: mac, json: { keyCheck: 'ab'.repeat(16) } })).status === 200, 'on');
  const other = await call('POST', '/backup/on', { token: mac, json: { keyCheck: 'cd'.repeat(16) } });
  assert(other.status === 409 && other.data.error === 'other_key', 'a different key while objects remain → 409');
  assert((await call('POST', '/backup/off', { token: mac, json: {} })).status === 200, 'off');
  const off = (await call('GET', '/backup/state', { token: mac })).data;
  assert(off.on === false && off.keyCheck === 'ab'.repeat(16) && off.offSince, 'off keeps the key check');
  assert((await call('POST', '/backup/on', { token: mac, json: { keyCheck: 'ab'.repeat(16) } })).status === 200, 'on again with the same key');

  // Recovery codes from the Mac.
  const proofs = Array.from({ length: 8 }, (_, i) => ({ proof: (i + 1).toString(16).repeat(64), keyCopy: `bG9ja2VkLWtleS1jb3B5LQ${i}` }));
  for (const p of proofs) tokens.push(p.proof, p.keyCopy);
  assert((await call('PUT', '/recovery', { token: mac, json: { codes: proofs.slice(0, 7) } })).status === 400, 'exactly eight codes');
  assert((await call('PUT', '/recovery', { token: mac, json: { codes: [...proofs.slice(0, 7), { proof: 'zz', keyCopy: 'x' }] } })).status === 400, 'proofs are 64 hex');
  assert((await call('PUT', '/recovery', { token: mac, json: { codes: proofs } })).status === 200, 'codes replaced');
  assert(JSON.stringify((await call('GET', '/recovery', { token: mac })).data) === JSON.stringify({ left: 8, withKey: 8 }), 'eight left, all with key copies');
  assert((await call('POST', '/recover', { json: { code: setupCodes[0], deviceName: 'x' } })).status === 403, 'old setup codes stop working');
  const rec = await call('POST', '/recover', { json: { proof: proofs[0].proof, deviceName: 'New Mac' } });
  assert(rec.status === 200 && rec.data.token && rec.data.keyCopy === proofs[0].keyCopy, 'a proof recovers with its key copy');
  const newMac = rec.data.token as string;
  tokens.push(newMac);

  // A detached Mac reads only.
  for (const [method, path, json] of [
    ['PUT', '/snapshot', undefined], ['POST', '/edits', { entries: [] }], ['POST', '/edits/ack', { through: 0 }], ['POST', '/pair', {}],
    ['POST', '/backup/upload', { name: name('a', '4'), size: 10 }], ['POST', '/backup/used/start', {}], ['POST', '/backup/audit', {}],
    ['POST', '/backup/off', {}], ['PUT', '/recovery', { codes: proofs }], ['POST', '/recovery/key', { proof: proofs[1].proof }],
    ['POST', '/backup/upload/abort', { name: name('a', '4'), uploadId: 'x' }],
  ] as [string, string, unknown][]) {
    const r = await call(method, path, { token: newMac, json });
    assert(r.status === 409 && r.data.error === 'detached', `detached ${method} ${path} → 409: ${r.status}`);
  }
  const phonePath = await cloud.fetch(new Request('http://cloud.test/api/library/tracks/T1/star', { method: 'POST', headers: { authorization: `Bearer ${newMac}`, 'content-type': 'application/json' }, body: '{"starred":true}' }));
  assert(phonePath.status === 409, 'a detached Mac cannot edit through the phone paths either');
  assert((await call('GET', '/backup/state', { token: mac })).data.on === true, 'nothing changed');
  assert(JSON.stringify((await call('GET', '/recovery', { token: mac })).data) === JSON.stringify({ left: 7, withKey: 7 }), 'recovery codes untouched by the detached Mac');
  for (const [method, path, json] of [
    ['POST', '/backup/exists', { names: [n3] }], ['POST', '/backup/download', { names: [n3] }], ['GET', '/backup/snapshots', undefined],
    ['GET', '/backup/state', undefined], ['GET', '/recovery', undefined], ['GET', '/status', undefined], ['GET', '/devices', undefined],
  ] as [string, string, unknown][]) {
    const r = await call(method, path, { token: newMac, json });
    assert(r.status === 200, `detached ${method} ${path} → 200: ${r.status}`);
  }
  assert((await call('POST', '/this-mac', { token: mac, json: {} })).status === 409, 'an attached Mac cannot claim');

  // "This is my Mac now".
  const claimed = await call('POST', '/this-mac', { token: newMac, json: {} });
  assert(claimed.status === 200 && claimed.data.ok && claimed.data.signedOut === 1, `claimed: ${JSON.stringify(claimed.data)}`);
  assert((await call('GET', '/status', { token: mac })).status === 401, 'the old Mac is signed out');
  assert((await call('GET', '/status', { token: phone })).status === 200, 'the phone stays signed in');
  const after = await call('POST', '/backup/upload', { token: newMac, json: { name: name('a', '4'), size: 10 } });
  assert(after.status === 200 && after.data.url, 'the claimed Mac can upload');

  // A code spent for its key copy.
  const key = await call('POST', '/recovery/key', { token: newMac, json: { proof: proofs[2].proof } });
  assert(key.status === 200 && key.data.keyCopy === proofs[2].keyCopy, 'key copy for a proof');
  assert((await call('POST', '/recovery/key', { token: newMac, json: { proof: proofs[2].proof } })).status === 403, 'a code is spent once');
  assert((await call('POST', '/recovery/key', { token: phone, json: { proof: proofs[3].proof } })).status === 403, 'not for phones');

  // ---- Daily housekeeping, on a cloud with its own clock ----
  const DAY = 86_400_000;
  const T0 = Date.now();
  let clock = new Date(T0);
  const at = (days: number, ms = 0) => new Date(T0 + days * DAY + ms);
  const hk = createCloud({ dataDir: mkdtempSync(join(tmpdir(), 'booth-cloud-hk-')), migrationsDir, setupSecret: SECRET, storage, now: () => clock });
  try {
    const hcall = (method: string, path: string, json?: unknown) => callOn(hk, method, path, { token: hmac, json });
    const hs = await callOn(hk, 'POST', '/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
    const hmac = hs.data.token as string;
    tokens.push(hmac);
    async function hput(n: string, size: number) {
      const u = await hcall('POST', '/backup/upload', { name: n, size });
      await fetch(u.data.url, { method: 'PUT', body: bytes(size) });
      assert((await hcall('POST', '/backup/upload/complete', { name: n, size })).status === 200, `hk complete ${n}`);
    }
    async function used(names: string[]) {
      const l = (await hcall('POST', '/backup/used/start', {})).data.listId;
      await hcall('POST', '/backup/used/add', { listId: l, names });
      await hcall('POST', '/backup/used/finish', { listId: l });
    }
    const o1 = name('a', 'b'), o2 = name('a', 'c');
    await hput(o1, 30);
    await hput(o2, 30);
    await used([]); // both unused since day 0
    assert(typeof hk.backupHousekeeping === 'function', 'backupHousekeeping is not a function');
    const r89 = await hk.backupHousekeeping(at(89));
    assert(r89.deleted === 0 && fake.objects.has(o1), 'nothing deleted on day 89');
    clock = at(89);
    await used([o2]); // o2 comes back into use on day 89
    const r90 = await hk.backupHousekeeping(at(90, 60_000));
    assert(r90.deleted === 1 && !fake.objects.has(o1) && fake.objects.has(o2), `day 90 deletes the unused object: ${JSON.stringify(r90)}`);
    assert((await hcall('POST', '/backup/exists', { names: [o1, o2] })).data.held.join() === o2, 'and its record');
    assert((await hk.backupHousekeeping(at(91))).deleted === 0 && fake.objects.has(o2), 'the object back in use survives day 91');

    // Abandoned multipart uploads and used-lists.
    const big = PART_PIECES * (PIECE_SIZE + TAG_SIZE) * 2;
    clock = at(91, -25 * 3_600_000);
    const oldUp = (await hcall('POST', '/backup/upload', { name: name('a', 'd'), size: big })).data.uploadId as string;
    clock = at(91, -2 * DAY);
    const oldList = (await hcall('POST', '/backup/used/start', {})).data.listId as string;
    clock = at(91, -3_600_000);
    const newUp = (await hcall('POST', '/backup/upload', { name: name('a', 'e'), size: big })).data.uploadId as string;
    clock = at(91);
    const r91 = await hk.backupHousekeeping(at(91));
    assert(r91.aborted === 1 && r91.listsDropped === 1, `abandoned upload and list: ${JSON.stringify(r91)}`);
    assert(!fake.uploads.has(oldUp) && fake.uploads.has(newUp), 'the day-old upload is aborted, the hour-old one kept');
    assert((await hcall('POST', '/backup/upload/status', { name: name('a', 'd'), uploadId: oldUp })).status === 404, "the aborted upload's record is gone");
    assert((await hcall('POST', '/backup/upload/status', { name: name('a', 'e'), uploadId: newUp })).status === 200, "the recent upload's record stays");
    assert((await hcall('POST', '/backup/used/add', { listId: oldList, names: [] })).status === 404, 'the abandoned list is dropped');
    // An upload that paused overnight but was asked about since is not abandoned.
    clock = at(91, -30 * 3_600_000);
    const pausedUp = (await hcall('POST', '/backup/upload', { name: name('a', 'f'), size: big })).data.uploadId as string;
    clock = at(91, -2 * 3_600_000);
    assert((await hcall('POST', '/backup/upload/parts', { name: name('a', 'f'), uploadId: pausedUp, parts: [1] })).status === 200, 'paused upload asks for a link');
    clock = at(91);
    await hk.backupHousekeeping(at(91));
    assert(fake.uploads.has(pausedUp), 'an upload active in the last day is kept');
    assert(hk.housekeepingDue(at(91, 23 * 3_600_000)) === false && hk.housekeepingDue(at(92, 60_000)) === true, 'the job is due a day after its last run');

    // A storage failure on one delete keeps that record and carries on.
    const o3 = name('w', 'b'), o4 = name('w', 'c');
    await hput(o3, 10);
    await hput(o4, 10);
    await used([o2]);
    fake.failNext(1);
    const rf = await hk.backupHousekeeping(at(91 + 91));
    assert(rf.deleted === 1, `one delete failed, the other went: ${JSON.stringify(rf)}`);
    const left = (await hcall('POST', '/backup/exists', { names: [o3, o4] })).data.held as string[];
    assert(left.length === 1 && fake.objects.has(left[0]), 'the failed one is still recorded and stored');
    assert((await hk.backupHousekeeping(at(91 + 91))).deleted === 1, 'and goes on the next run');

    // Backup off for 90 days with nothing left: the key check goes.
    assert((await hcall('POST', '/backup/on', { keyCheck: 'ef'.repeat(16) })).status === 200, 'hk on');
    clock = at(200);
    assert((await hcall('POST', '/backup/off', {})).status === 200, 'hk off');
    await hk.backupHousekeeping(at(289));
    assert((await hcall('GET', '/backup/state')).data.keyCheck === 'ef'.repeat(16), 'key check kept within 90 days');
    const rOff = await hk.backupHousekeeping(at(290, 60_000));
    assert(rOff.deleted >= 1 && !fake.objects.has(o2), 'everything deleted after 90 days off');
    assert((await hcall('GET', '/backup/state')).data.keyCheck === null, 'key check cleared once nothing is left');

    // The daily wake call (BOO-219): no sign-in, runs the job only when it's due, and waits for it.
    clock = at(291, -3_600_000);
    const notDue = await callOn(hk, 'POST', '/wake');
    assert(notDue.status === 200 && notDue.data.ran === false, `wake before the job is due: ${JSON.stringify(notDue)}`);
    clock = at(291, 120_000);
    const due = await callOn(hk, 'POST', '/wake');
    assert(due.status === 200 && due.data.ran === true && JSON.stringify(due.data) === '{"ran":true}', `wake runs a due job and says only that: ${JSON.stringify(due)}`);
    assert(hk.housekeepingDue(at(291, 180_000)) === false, 'and records the run');
    assert((await callOn(hk, 'POST', '/wake')).data.ran === false, 'a second wake the same day does nothing');
    clock = at(292, 180_000);
    const both = await Promise.all([callOn(hk, 'POST', '/wake'), callOn(hk, 'POST', '/wake')]);
    assert(both.map((w) => w.data.ran).join() === 'true,false', `two wakes at once run the job once: ${JSON.stringify(both)}`);
    assert((await callOn(hk, 'GET', '/wake')).status === 401, 'only POST wakes');
  } finally {
    hk.close();
  }

  // A cloud without backup storage answers a wake too, and runs nothing.
  const bareWake = await callOn(bare, 'POST', '/wake');
  assert(bareWake.status === 200 && bareWake.data.ran === false, `wake without storage: ${JSON.stringify(bareWake)}`);

  // Nothing secret logged.
  const all = logged.join('\n');
  for (const t of tokens) assert(!all.includes(t), 'a token, proof or key copy was logged');
  assert(!all.includes('X-Amz-Signature') && !all.includes(creds.secretAccessKey), 'a link or the storage key was logged');
} finally {
  cloud.close();
  bare.close();
  fake.stop();
}
report('OK: backup routes hand out links, keep records, retain snapshots and keep recovered Macs read-only');
