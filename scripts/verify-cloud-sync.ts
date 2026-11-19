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
 * a cloud rebuilt behind our cursor resets it to 0. Version skew: an edit this build can't read stops the
 * cursor and the ack before it (and applies once Booth updates); a cloud on another migration pauses the
 * pull and keeps edits it refuses as invalid queued.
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
import { enqueue, getState, outboxCount, peek, setState } from '../src/lib/server/cloud/outbox';
import { createCloudSync, type CloudSyncDeps } from '../src/lib/server/cloud/sync';
import type { EditEntry } from '../src/lib/server/edits/types';
import { validateEditBody } from '../src/lib/server/edits/validate';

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
let clock = Date.parse('2026-11-19T12:00:00.000Z');
const advance = (ms: number) => { clock += ms; };
let migrationName = expectedMigration(migrationsDir);
/** The Mac's edit validator; swapped to play an older build that doesn't know an edit kind yet. */
let validate: typeof validateEditBody = validateEditBody;
const snapshotPuts = () => requests.filter((r) => r === 'PUT /api/cloud/v1/snapshot').length;
/** Answer one edits POST with a made-up result list, for statuses the real cloud rarely gives. */
const fakeEditsAnswer = (results: unknown[]): CloudSyncDeps['fetch'] => async (req) => {
  if (req.method === 'POST' && new URL(req.url).pathname === '/api/cloud/v1/edits') { fetchImpl = realFetch; return Response.json({ results }); }
  return realFetch(req);
};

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
  migration: () => migrationName,
  validate: (b) => validate(b),
  artwork: () => art,
  now: () => new Date(clock),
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

// A 'failed' result (logged on the cloud, replays there) leaves the outbox too.
enqueue(db, { at: at(6), body: { type: 'track.note', trackId: tracks[0], note: 'f' } });
fetchImpl = fakeEditsAnswer([{ id: 99, status: 'failed', reason: 'boom' }]);
await sync.pushEdits();
assert(outboxCount(db) === 0, "a 'failed' result leaves the outbox");

// Only entries the cloud answered for leave the outbox.
for (const [i, note] of ['p', 'q', 'r'].entries()) enqueue(db, { at: at(7 + i), body: { type: 'track.note', trackId: tracks[0], note } });
fetchImpl = fakeEditsAnswer([{ id: 100, status: 'logged' }, { id: 101, status: 'logged' }]);
let latestNow = (await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.latestEditId as number;
await sync.pushEdits();
assert(outboxCount(db) === 0, 'the unanswered entry went up in the next request');
let sentNotes = (await call('GET', `/api/cloud/v1/edits?after=${latestNow}`, { token: desktopToken })).data.entries.map((e: { body: { note: string } }) => e.body.note);
assert(JSON.stringify(sentNotes) === '["r"]', `only the unanswered entry was resent: ${JSON.stringify(sentNotes)}`);

// An entry too big for any request is dropped (logged by type); the ones around it still go.
latestNow = (await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.latestEditId as number;
enqueue(db, { at: at(10), body: { type: 'track.note', trackId: tracks[0], note: 'before' } });
enqueue(db, { at: at(11), body: { type: 'track.note', trackId: tracks[0], note: 'huge-'.repeat(220_000) } });
enqueue(db, { at: at(12), body: { type: 'track.note', trackId: tracks[0], note: 'after' } });
await sync.pushEdits();
sentNotes = (await call('GET', `/api/cloud/v1/edits?after=${latestNow}`, { token: desktopToken })).data.entries.map((e: { body: { note: string } }) => e.body.note);
assert(outboxCount(db) === 0 && JSON.stringify(sentNotes) === '["before","after"]', `oversized dropped, neighbours sent: ${JSON.stringify(sentNotes)}`);
assert(logs.some((l) => l.includes('too large')) && !logs.some((l) => l.includes('huge-')), 'the oversized drop is logged without its body');

// A lone entry over the batch budget but within the cloud's cap goes up on its own.
latestNow = (await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.latestEditId as number;
const longIds = Array.from({ length: 5000 }, (_, i) => `${String(i).padStart(6, '0')}-${'t'.repeat(140)}`);
enqueue(db, { at: at(13), body: { type: 'entry.order', playlistId: 'NOPE', trackIds: longIds } });
const loneBytes = Buffer.byteLength(JSON.stringify(peek(db)[0]));
assert(loneBytes > 700 * 1024 && loneBytes < 1024 * 1024, `the lone entry is ~700 KiB: ${loneBytes}`);
const tooLargeLogs = logs.filter((l) => l.includes('too large')).length;
assert((await sync.pushEdits()) === 1 && outboxCount(db) === 0, 'the lone entry was sent');
const lone = (await call('GET', `/api/cloud/v1/edits?after=${latestNow}`, { token: desktopToken })).data.entries;
assert(lone.length === 1 && lone[0].body.trackIds.length === 5000 && logs.filter((l) => l.includes('too large')).length === tooLargeLogs, 'the cloud logged it, nothing dropped');

// The desktop's own edits come back on the pull and are skipped, not applied again.
const journalBefore = fixtureDeps.log.journal.length;
assert((await sync.pullAndApply()) === 0 && fixtureDeps.log.journal.length === journalBefore, 'own edits skipped on the pull');

// 3. A paired phone stars a track; the desktop pulls it, applies it once and acknowledges.
const pair = await call('POST', '/api/cloud/v1/pair', { token: desktopToken });
const claim = await call('POST', '/api/cloud/v1/pair/claim', { json: { code: pair.data.code, deviceName: 'iPhone', returnToken: true } });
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

// 5. A tick that applied phone edits pushes a snapshot (15s after the last attempt), and the cloud's copy matches.
await call('PUT', `/api/library/tracks/${tracks[1]}/star`, { token: phoneToken });
advance(16_000);
requests.length = 0;
await sync.tick();
assert(snapshotPuts() === 1, `a tick that applied phone edits pushes a snapshot: ${requests.join(', ')}`);
assert((db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(tracks[1]) as { starred_at: string | null }).starred_at, 'that tick applied the phone edit');
status = await call('GET', '/api/cloud/v1/status', { token: desktopToken });
assert(status.data.editsThrough === Number(getState(db, 'cursor')) && status.data.editsThrough === status.data.latestEditId, `cloud copy is through our cursor: ${JSON.stringify(status.data)}`);
const cloudTrack = await call('GET', `/api/library/releases?limit=5`, { token: phoneToken });
assert(cloudTrack.status === 200, 'the cloud reads the new snapshot');
assert((await sync.pushSnapshot()) === 'unchanged', 'no change, no snapshot');
requests.length = 0;
await sync.tick();
assert(!requests.includes('PUT /api/cloud/v1/snapshot'), `a tick with nothing changed pushes no snapshot: ${requests.join(', ')}`);
assert(!requests.includes('POST /api/cloud/v1/edits/ack'), 'nor re-acknowledges');

// A local change within 60s of the last snapshot is held, and goes up once the gap has passed.
advance(10_000);
db.prepare(`UPDATE track SET note = 'held' WHERE id = ?`).run(tracks[2]);
requests.length = 0;
await sync.tick();
assert(snapshotPuts() === 0, 'a change 10s after the last snapshot is held');
advance(51_000);
await sync.tick();
assert(snapshotPuts() === 1, 'and goes up once 60s have passed');

// A change made while a snapshot is uploading isn't counted as sent: the copy predates it.
advance(61_000);
db.prepare(`UPDATE track SET note = 'before copy' WHERE id = ?`).run(tracks[2]);
fetchImpl = async (req) => {
  if (req.method === 'PUT' && new URL(req.url).pathname === '/api/cloud/v1/snapshot') {
    db.prepare(`UPDATE track SET note = 'during upload' WHERE id = ?`).run(tracks[2]);
  }
  return realFetch(req);
};
requests.length = 0;
await sync.tick();
fetchImpl = realFetch;
assert(snapshotPuts() === 1, 'the snapshot went up');
advance(61_000);
requests.length = 0;
await sync.tick();
assert(snapshotPuts() === 1, 'the next eligible tick pushes the in-upload change');
advance(61_000);
requests.length = 0;
await sync.tick();
assert(snapshotPuts() === 0, 'and then nothing is pending (saving the push time is not a change)');

// A push that fails doesn't stop the pull.
enqueue(db, { at: at(20), body: { type: 'track.note', trackId: tracks[0], note: 'stuck' } });
await call('DELETE', `/api/library/tracks/${tracks[1]}/star`, { token: phoneToken });
fetchImpl = async (req) => (req.method === 'POST' && new URL(req.url).pathname === '/api/cloud/v1/edits' ? new Response('down', { status: 503 }) : realFetch(req));
await sync.tick();
fetchImpl = realFetch;
assert(outboxCount(db) === 1 && sync.status().lastError?.includes('503'), 'the push failed and says so');
assert(!(db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(tracks[1]) as { starred_at: string | null }).starred_at, 'the phone edit still arrived');
await sync.pushEdits();

// After a version mismatch, no snapshot is rebuilt until this build's migration changes.
const goodMigration = migrationName;
migrationName = '000_old.sql';
db.prepare(`UPDATE track SET note = 'v1' WHERE id = ?`).run(tracks[2]);
advance(61_000);
requests.length = 0;
await sync.tick();
assert(snapshotPuts() === 1 && sync.status().lastError?.includes('needs updating'), `the cloud refuses our version: ${sync.status().lastError}`);
db.prepare(`UPDATE track SET note = 'v2' WHERE id = ?`).run(tracks[2]);
advance(120_000);
await sync.tick();
assert(snapshotPuts() === 1 && sync.status().lastError?.includes('needs updating'), 'no rebuild while the migration is the same');
advance(30 * 60_000);
await sync.tick();
assert(snapshotPuts() === 2 && sync.status().lastError?.includes('needs updating'), 'retried after 30 minutes (the cloud may have been updated)');
advance(5 * 60_000);
await sync.tick();
assert(snapshotPuts() === 2, 'and not again for another 30 minutes');
migrationName = goodMigration;
await sync.tick();
assert(snapshotPuts() === 3 && sync.status().lastError === null, 'a new migration sends it, and the error clears');

// 6. Art missing on the cloud is uploaded once.
const img = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
art = [{ name: 'itunes-abc.jpg', size: img.length, mtimeMs: 1_700_000_000_000, read: () => img }];
assert((await sync.pushArtwork()) === 1, 'missing art uploaded');
assert((await sync.pushArtwork()) === 0, 'not uploaded twice');
const check = await call('POST', '/api/cloud/v1/artwork/check', { token: desktopToken, json: { files: art.map(({ name, size, mtimeMs }) => ({ name, size, mtimeMs })) } });
assert(check.data.missing.length === 0, 'the cloud has it, with its size and time');
art = [{ ...art[0], mtimeMs: 1_700_000_100_000 }];
assert((await sync.pushArtwork()) === 1, 'a changed file goes up again');

// A file the cloud refuses is skipped and logged by name; the rest go; the check isn't repeated.
const big = { name: 'itunes-big.jpg', size: 21 * 1024 * 1024, mtimeMs: 1_700_000_000_000, read: () => new Uint8Array(21 * 1024 * 1024) };
const small = { name: 'itunes-small.jpg', size: 3, mtimeMs: 1_700_000_000_000, read: () => new Uint8Array([1, 2, 3]) };
art = [big, small];
assert((await sync.pushArtwork()) === 1, 'the refused file is skipped, the other uploaded');
assert(logs.some((l) => l.includes('itunes-big.jpg')), 'the refusal is logged by name');
requests.length = 0;
assert((await sync.pushArtwork()) === 0 && requests.length === 0, 'the same list is not checked again');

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

// Version skew: an edit this build can't read stops the pull there. The cursor and the
// acknowledgement stay before it, so it is fetched again (and the cloud keeps it) until Booth updates.
const NEEDS_UPDATE = 'Booth needs updating to read edits from Booth Cloud.';
const noteOf = (id: string) => (db.prepare(`SELECT note FROM track WHERE id = ?`).get(id) as { note: string | null }).note;
const cursorBefore = Number(getState(db, 'cursor'));
validate = (b) => ((b as { note?: unknown })?.note === 'from-the-future' ? { ok: false, error: 'unknown edit type' } : validateEditBody(b));
await call('PUT', `/api/library/tracks/${tracks[0]}/note`, { token: phoneToken, json: { note: 'before-the-future' } });
await call('PUT', `/api/library/tracks/${tracks[1]}/note`, { token: phoneToken, json: { note: 'from-the-future' } });
await call('PUT', `/api/library/tracks/${tracks[2]}/note`, { token: phoneToken, json: { note: 'after-the-future' } });
const skewLatest = (await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.latestEditId as number;
await sync.tick();
assert(noteOf(tracks[0]) === 'before-the-future', 'the edit before the unknown one is applied');
assert(Number(getState(db, 'cursor')) === cursorBefore + 1, `the cursor stops before the unknown edit: ${getState(db, 'cursor')} vs ${cursorBefore + 1}`);
assert(getState(db, 'acked') === String(cursorBefore + 1), `nothing past it is acknowledged: ${getState(db, 'acked')}`);
assert(noteOf(tracks[2]) !== 'after-the-future', 'nothing after it is applied');
assert((await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.waitingForMac === 2, 'the cloud still has both waiting for the Mac');
assert(sync.status().lastError === NEEDS_UPDATE, `the status says Booth needs updating: ${sync.status().lastError}`);
// "Updating" Booth: the validator now knows the kind, and the next pull applies it.
validate = validateEditBody;
await sync.tick();
assert(noteOf(tracks[1]) === 'from-the-future' && noteOf(tracks[2]) === 'after-the-future', 'after updating, the next pull applies it and what followed');
assert(Number(getState(db, 'cursor')) === skewLatest && getState(db, 'acked') === String(skewLatest), 'and the cursor and ack catch up');
assert(sync.status().lastError === null, `the error clears: ${sync.status().lastError}`);

// A cloud on another migration: the pull pauses entirely, and edits it refuses as invalid stay queued.
migrationName = '000_old.sql';
const pausedCursor = getState(db, 'cursor');
await call('PUT', `/api/library/tracks/${tracks[2]}/note`, { token: phoneToken, json: { note: 'while-mismatched' } });
db.prepare(`INSERT INTO cloud_outbox (at, body) VALUES (?, ?)`).run(at(30), JSON.stringify({ type: 'track.nonsense', trackId: tracks[0] }));
enqueue(db, { at: at(31), body: { type: 'track.note', trackId: tracks[0], note: 'valid-while-mismatched' } });
latestNow = (await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.latestEditId as number;
advance(61_000);
await sync.tick();
assert(getState(db, 'cursor') === pausedCursor && noteOf(tracks[2]) !== 'while-mismatched', 'the pull is paused');
assert(sync.status().lastError === NEEDS_UPDATE, `the status says so: ${sync.status().lastError}`);
assert(outboxCount(db) === 1 && (peek(db)[0].body as { type: string }).type === 'track.nonsense', `the refused edit stays queued: ${outboxCount(db)}`);
sentNotes = (await call('GET', `/api/cloud/v1/edits?after=${latestNow}`, { token: desktopToken })).data.entries.map((e: { body: { note?: string } }) => e.body.note);
assert(sentNotes.includes('valid-while-mismatched'), `the valid edit beside it still went up: ${JSON.stringify(sentNotes)}`);
migrationName = goodMigration;
advance(61_000);
await sync.tick();
assert(noteOf(tracks[2]) === 'while-mismatched', 'once the versions match, the pull carries on');
assert(outboxCount(db) === 0, 'and the refused edit is dropped then');

cloud.close();
rmSync(dataDir, { recursive: true, force: true });
console.log('OK: the desktop sync loop sends, pulls, applies, acknowledges and snapshots');
