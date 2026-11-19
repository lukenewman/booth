/**
 * The desktop's sync loop against an in-process cloud. Load-bearing (review focus 4–5):
 *  - outbox edits go up in order and leave the outbox only when the cloud logged them;
 *  - with the cloud unreachable, edits stay queued and nothing throws; they go up on the next tick;
 *  - phone edits are pulled after the cursor, applied once, acknowledged; the desktop's own edits are skipped;
 *  - a tick that applied phone edits pushes a snapshot, and the cloud's copy then matches;
 *  - a tick with nothing changed pushes nothing;
 *  - art missing on the cloud is uploaded once.
 * Also: an edit the cloud refuses as invalid leaves the queue (logged, without its body); a whole-request
 * error (401) keeps everything queued; one edit that throws while applying doesn't stall the cursor;
 * a cloud rebuilt behind our cursor resets it to 0.
 *
 * Run: bun verify scripts/verify-cloud-sync.ts
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { expectedMigration } from '../cloud/library';
import { makeFixture } from './edits-fixture';
import { applyEdit } from '../src/lib/server/edits/apply';
import { enqueue, getState, outboxCount, setState } from '../src/lib/server/cloud/outbox';
import { createCloudSync, type CloudSyncDeps } from '../src/lib/server/cloud/sync';
import type { EditEntry } from '../src/lib/server/edits/types';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-sync-'));
const cloud = createCloud({ dataDir, migrationsDir, setupSecret: SECRET });
const base = 'http://cloud.test';

async function call(method: string, path: string, opts: { token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await cloud.fetch(new Request(base + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined }));
  return { status: res.status, data: (await res.json()) as any };
}

const setup = await call('POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
assert(setup.status === 200, `setup: ${setup.status}`);
const desktopToken = setup.data.token as string;

const { db, tracks, deps: fixtureDeps, at } = makeFixture();
const logs: string[] = [];
const requests: string[] = [];
const realFetch = async (req: Request) => { requests.push(`${req.method} ${new URL(req.url).pathname}`); return cloud.fetch(req); };
let fetchImpl: CloudSyncDeps['fetch'] = realFetch;
let throwOnApply: string | null = null;
const snapTmp = join(dataDir, 'desk-snapshot.db');
let art: ReturnType<CloudSyncDeps['artwork']> = [];

const config = { url: base, token: desktopToken };
const sync = createCloudSync({
  db,
  config,
  fetch: (req) => fetchImpl(req),
  applyRemote: (entry: EditEntry) => {
    if (throwOnApply && entry.body.type === 'track.note' && entry.body.note === throwOnApply) throw new Error('boom');
    return applyEdit(db, entry, fixtureDeps);
  },
  snapshot: () => {
    rmSync(snapTmp, { force: true });
    db.exec(`VACUUM INTO '${snapTmp}'`);
    return Bun.gzipSync(readFileSync(snapTmp));
  },
  migration: () => expectedMigration(migrationsDir),
  artwork: () => art,
  now: () => new Date(),
  log: (m) => logs.push(m),
});

// The phone needs a snapshot on the cloud before it can edit.
assert((await sync.pushSnapshot()) === 'sent', 'the first snapshot goes up');

// 1. Two queued edits go up in order, logged with origin 'desktop', and leave the outbox.
enqueue(db, { at: at(1), body: { type: 'track.note', trackId: tracks[0], note: 'first' } });
enqueue(db, { at: at(2), body: { type: 'track.note', trackId: tracks[1], note: 'second' } });
assert((await sync.pushEdits()) === 2, 'two edits sent');
let status = await call('GET', '/api/cloud/v1/status', { token: desktopToken });
assert(status.data.latestEditId === 2, `cloud latestEditId 2: ${JSON.stringify(status.data)}`);
assert(outboxCount(db) === 0, 'outbox empty after the cloud logged them');
const logged = await call('GET', '/api/cloud/v1/edits?after=0', { token: desktopToken });
assert(logged.data.entries.length === 2 && logged.data.entries.every((e: { origin: string }) => e.origin === 'desktop'), 'both logged with origin desktop');
assert(logged.data.entries[0].body.note === 'first' && logged.data.entries[1].body.note === 'second', 'in order');

// 2. Unreachable: the tick resolves, the edit stays queued, the error shows; the next tick sends it.
enqueue(db, { at: at(3), body: { type: 'track.note', trackId: tracks[2], note: 'third' } });
fetchImpl = async () => { throw new TypeError('fetch failed'); };
await sync.tick();
assert(outboxCount(db) === 1, 'the edit stays queued while the cloud is unreachable');
assert(sync.status().lastError?.includes('fetch failed'), `lastError set: ${sync.status().lastError}`);
fetchImpl = realFetch;
await sync.tick();
assert(outboxCount(db) === 0, 'the next tick sends it');
assert(sync.status().lastError === null && sync.status().lastOkAt !== null, 'the error clears after a good tick');

// A whole-request error (signed out) keeps everything queued.
enqueue(db, { at: at(4), body: { type: 'track.note', trackId: tracks[2], note: 'fourth' } });
config.token = 'not-a-token';
let threw = false;
try { await sync.pushEdits(); } catch { threw = true; }
assert(threw && outboxCount(db) === 1, 'a 401 keeps the outbox');
config.token = desktopToken;
assert((await sync.pushEdits()) === 1 && outboxCount(db) === 0, 'sent once signed in');

// An edit the cloud refuses as invalid leaves the queue and is logged without its body.
db.prepare(`INSERT INTO cloud_outbox (at, body) VALUES (?, ?)`).run(at(5), JSON.stringify({ type: 'track.note', trackId: tracks[0], note: 'secret-words', bogus: { nested: 1 }, extra: true, x: 'y'.repeat(10) }).replace('"track.note"', '"track.nonsense"'));
await sync.pushEdits();
assert(outboxCount(db) === 0, 'an invalid edit leaves the outbox');
assert(logs.some((l) => l.includes('dropped')) && !logs.some((l) => l.includes('secret-words')), 'the drop is logged without the body');

// The desktop's own edits come back on the pull and are skipped, not applied again.
const journalBefore = fixtureDeps.log.journal.length;
assert((await sync.pullAndApply()) === 0 && fixtureDeps.log.journal.length === journalBefore, 'own edits skipped on the pull');

// 3. A paired phone stars a track; the desktop pulls it, applies it once and acknowledges.
const pair = await call('POST', '/api/cloud/v1/pair', { token: desktopToken });
const claim = await call('POST', '/api/cloud/v1/pair/claim', { json: { code: pair.data.code, deviceName: 'iPhone' } });
const phoneToken = claim.data.token as string;
const star = await call('PUT', `/api/library/tracks/${tracks[0]}/star`, { token: phoneToken });
assert(star.status === 200, `phone star: ${star.status} ${JSON.stringify(star.data)}`);
assert((await call('GET', '/api/cloud/v1/status', { token: phoneToken })).data.waitingForMac === 1, 'one edit waiting for the Mac');
const appliedCount = await sync.pullAndApply();
assert(appliedCount === 1, `one applied: ${appliedCount}`);
const starred = db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(tracks[0]) as { starred_at: string | null };
assert(starred.starred_at, 'the fixture track is starred');
assert(fixtureDeps.log.journal.slice(journalBefore).some((j) => j.origin === 'phone'), 'journaled with origin phone');
status = await call('GET', '/api/cloud/v1/status', { token: phoneToken });
assert(status.data.waitingForMac === 0, `acknowledged: ${JSON.stringify(status.data)}`);

// 4. Nothing re-applied on a second pull.
assert((await sync.pullAndApply()) === 0, 'cursor moved; nothing re-applied');

// 5. After applying phone edits the snapshot goes up and matches; with nothing changed it doesn't.
assert((await sync.pushSnapshot()) === 'sent', 'a snapshot after applying phone edits');
status = await call('GET', '/api/cloud/v1/status', { token: desktopToken });
assert(status.data.editsThrough === Number(getState(db, 'cursor')) && status.data.editsThrough === status.data.latestEditId, `cloud copy is through our cursor: ${JSON.stringify(status.data)}`);
const cloudTrack = await call('GET', `/api/library/releases?limit=5`, { token: phoneToken });
assert(cloudTrack.status === 200, 'the cloud reads the new snapshot');
assert((await sync.pushSnapshot()) === 'unchanged', 'no change, no snapshot');
requests.length = 0;
await sync.tick();
assert(!requests.includes('PUT /api/cloud/v1/snapshot'), `a tick with nothing changed pushes no snapshot: ${requests.join(', ')}`);
assert(!requests.includes('POST /api/cloud/v1/edits/ack'), 'nor re-acknowledges');

// 6. Art missing on the cloud is uploaded once.
const img = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
art = [{ name: 'itunes-abc.jpg', size: img.length, mtimeMs: 1_700_000_000_000, read: () => img }];
assert((await sync.pushArtwork()) === 1, 'missing art uploaded');
assert((await sync.pushArtwork()) === 0, 'not uploaded twice');
const check = await call('POST', '/api/cloud/v1/artwork/check', { token: desktopToken, json: { files: art.map(({ name, size, mtimeMs }) => ({ name, size, mtimeMs })) } });
assert(check.data.missing.length === 0, 'the cloud has it, with its size and time');
art = [{ ...art[0], mtimeMs: 1_700_000_100_000 }];
assert((await sync.pushArtwork()) === 1, 'a changed file goes up again');

// One edit that throws while applying is logged and skipped; the cursor still moves past it.
throwOnApply = 'explodes';
await call('PUT', `/api/library/tracks/${tracks[1]}/note`, { token: phoneToken, json: { note: 'explodes' } });
await call('PUT', `/api/library/tracks/${tracks[2]}/note`, { token: phoneToken, json: { note: 'fine' } });
const latestBefore = (await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.latestEditId as number;
const n = await sync.pullAndApply();
assert(n === 1 && Number(getState(db, 'cursor')) === latestBefore, `the bad edit doesn't stall the cursor: applied ${n}, cursor ${getState(db, 'cursor')}`);
assert(logs.some((l) => l.includes('could not apply')) && !logs.some((l) => l.includes('explodes')), 'the failure is logged without its body');
throwOnApply = null;

// A cloud rebuilt behind our cursor: reset to 0 and pull from the start.
setState(db, 'cursor', '999');
await sync.pullAndApply();
assert(Number(getState(db, 'cursor')) === latestBefore, `cursor reset and caught up: ${getState(db, 'cursor')}`);
assert(logs.some((l) => l.includes('reset')), 'the reset is logged');

cloud.close();
rmSync(dataDir, { recursive: true, force: true });
console.log('OK: the desktop sync loop sends, pulls, applies, acknowledges and snapshots');
