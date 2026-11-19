/**
 * End to end: the cloud running in-process, a desktop fixture with the real sync
 * client, and a phone driving the cloud's HTTP endpoints at the desktop's paths.
 * One assertion block per behaviour in the spec's verification section (7):
 *  1. phone edits made while the laptop is closed land on the laptop in one tick,
 *     in its history log with origin phone, with managed-file writes asked for;
 *  2. a laptop edit shows on the phone after one tick;
 *  3. the same fact edited on both sides: the newer wins on both, either way round;
 *  4. a snapshot swap loses no edit that arrived during the upload;
 *  5. applying the same entries twice changes nothing;
 *  6. a snapshot from another database version is refused; laptop edits keep flowing, phone edits
 *     wait (the pull pauses across versions) and arrive once the versions match;
 *  7. an edit for a target that went away is skipped and reported, nothing deleted;
 *  8. with no cloud configured, nothing is queued for it.
 * Plus the laptop asleep for days: 50 phone edits, one tick applies them in order
 * and sends exactly one snapshot.
 *
 * Run: bun verify scripts/verify-cloud-e2e.ts
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { createCloud } from '../cloud/server';
import { expectedMigration } from '../cloud/library';
import { makeFixture } from './edits-fixture';
import { applyEdit } from '../src/lib/server/edits/apply';
import type { EditBody, EditEntry } from '../src/lib/server/edits/types';
import { cloudConfig } from '../src/lib/server/cloud/config';
import { getState, outboxCount, peek, setState } from '../src/lib/server/cloud/outbox';
import { queueForCloud } from '../src/lib/server/cloud/queue';
import { createCloudSync, type CloudSyncDeps } from '../src/lib/server/cloud/sync';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-e2e-'));
// The desktop has a cloud configured for behaviours 1–7 (the queue gate reads these live); restored on exit.
const savedEnv = { url: process.env.BOOTH_CLOUD_URL, token: process.env.BOOTH_CLOUD_TOKEN };
const restoreEnv = () => {
  if (savedEnv.url === undefined) delete process.env.BOOTH_CLOUD_URL; else process.env.BOOTH_CLOUD_URL = savedEnv.url;
  if (savedEnv.token === undefined) delete process.env.BOOTH_CLOUD_TOKEN; else process.env.BOOTH_CLOUD_TOKEN = savedEnv.token;
};
process.env.BOOTH_CLOUD_URL = 'http://cloud.test';
process.env.BOOTH_CLOUD_TOKEN = 'desktop-token-for-the-gate';
// Cleanup on any exit, including a failed assertion (which exits the process).
process.on('exit', () => { restoreEnv(); rmSync(dataDir, { recursive: true, force: true }); });

// One clock for the cloud and the Mac, moved by hand. Starts at the real time: the cloud refuses
// edits stamped more than a day ahead of its real clock.
let clock = Math.floor(Date.now() / 1000) * 1000;
const T = clock;
const advance = (ms: number) => { clock += ms; };
const setClock = (ms: number) => { clock = ms; };

const cloud = createCloud({ dataDir, migrationsDir, setupSecret: SECRET, now: () => new Date(clock) });
const base = 'http://cloud.test';

const requests: string[] = [];
async function call(method: string, path: string, opts: { token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await cloud.fetch(new Request(base + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined }));
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as any };
}

// --- Desktop fixture: three tracks plus one we'll delete (7), and a gig with a section (1). ---
const { db, artist, release, tracks, deps: fixtureDeps } = makeFixture();
const doomed = ulid();
db.prepare(`INSERT INTO track (id, title, artist_id, album, release_id, position, duration_ms) VALUES (?, 'B2 tune', ?, 'LP', ?, 'B2', 300000)`).run(doomed, artist, release);
const gig = ulid();
const section = ulid();
const local = (body: EditBody) => applyEdit(db, { at: new Date(clock).toISOString(), origin: 'desktop', body }, fixtureDeps);
assert(local({ type: 'playlist.create', playlistId: gig, unsortedId: ulid(), name: 'Friday', targetMinutes: 120, rule: null }).status === 'applied', 'gig created');
assert(local({ type: 'section.add', playlistId: gig, sectionId: section, name: 'Warm-up' }).status === 'applied', 'section added');

/** What applyLocal does: apply with origin desktop, then hand it to the same cloud queue gate. */
function laptopEdit(body: EditBody) {
  const r = local(body);
  assert(r.status === 'applied', `laptop edit applied: ${JSON.stringify(r)}`);
  queueForCloud(db, r, body);
  return r;
}

const setup = await call('POST', '/api/cloud/v1/setup', { json: { secret: SECRET, deviceName: 'Mac' } });
assert(setup.status === 200, `setup: ${setup.status}`);
const desktopToken = setup.data.token as string;

const logs: string[] = [];
const snapTmp = join(dataDir, 'desk-snapshot.db');
const makeSnapshot = () => {
  rmSync(snapTmp, { force: true });
  db.exec(`VACUUM INTO '${snapTmp}'`);
  return Bun.gzipSync(readFileSync(snapTmp));
};
const goodMigration = expectedMigration(migrationsDir);
let migrationName = goodMigration;
const sync = createCloudSync({
  db,
  config: { url: base, token: desktopToken },
  fetch: async (req) => { requests.push(`${req.method} ${new URL(req.url).pathname}`); return cloud.fetch(req); },
  applyRemote: (entry: EditEntry) => applyEdit(db, entry, fixtureDeps),
  snapshot: makeSnapshot,
  migration: () => migrationName,
  artwork: () => [],
  now: () => new Date(clock),
  log: (m) => logs.push(m),
});
const snapshotPuts = () => requests.filter((r) => r === 'PUT /api/cloud/v1/snapshot').length;
const latestEditId = async () => (await call('GET', '/api/cloud/v1/status', { token: desktopToken })).data.latestEditId as number;

assert((await sync.pushSnapshot()) === 'sent', 'the first snapshot goes up');

const pair = await call('POST', '/api/cloud/v1/pair', { token: desktopToken });
const claim = await call('POST', '/api/cloud/v1/pair/claim', { json: { code: pair.data.code, deviceName: 'iPhone', returnToken: true } });
assert(claim.status === 200, `phone paired: ${claim.status}`);
const phone = claim.data.token as string;

const deskTrack = (id: string) => db.prepare(`SELECT starred_at, note, tapped_bpm FROM track WHERE id = ?`).get(id) as { starred_at: string | null; note: string | null; tapped_bpm: number | null } | null;
/** A track as the phone sees it: star and note from the release page, tapped tempo from the track page. */
async function cloudTrack(id: string): Promise<{ starred_at: string | null; note: string | null; tapped_bpm: number | null }> {
  const rel = await call('GET', `/api/library/releases/${release}`, { token: phone });
  const detail = await call('GET', `/api/library/tracks/${id}`, { token: phone });
  assert(rel.status === 200 && detail.status === 200, `phone reads track ${id}: ${rel.status} ${detail.status}`);
  const row = (rel.data.tracks as { id: string; starred_at: string | null; note: string | null }[]).find((t) => t.id === id);
  assert(row, `track ${id} is on its release page`);
  return { starred_at: row.starred_at, note: row.note, tapped_bpm: detail.data.track.tapped_bpm };
}
const cloudNote = async (id: string) => (await cloudTrack(id)).note;

// ---------------------------------------------------------------------------------------------
// 1. Phone edits while the laptop is closed (no ticks), then one tick lands all three.
advance(5_000);
const journalBefore1 = fixtureDeps.log.journal.length;
const ownedBefore1 = fixtureDeps.log.ownedTracks.length;
assert((await call('PUT', `/api/library/tracks/${tracks[0]}/star`, { token: phone })).status === 200, 'phone stars');
const added = await call('POST', `/api/playlists/${gig}/tracks`, { token: phone, json: { trackId: tracks[0], sectionId: section } });
assert(added.status === 200 && added.data.added === true, `phone adds to the gig section: ${JSON.stringify(added)}`);
assert((await call('PUT', `/api/library/tracks/${tracks[0]}/note`, { token: phone, json: { note: 'great opener' } })).status === 200, 'phone notes');
assert((await call('GET', '/api/cloud/v1/status', { token: phone })).data.waitingForMac === 3, 'three edits waiting for the Mac');
assert(!deskTrack(tracks[0])!.starred_at && fixtureDeps.log.journal.length === journalBefore1, 'nothing reached the closed laptop');

await sync.tick();
const t0 = deskTrack(tracks[0])!;
assert(t0.starred_at && t0.note === 'great opener', `star and note landed on the laptop: ${JSON.stringify(t0)}`);
const entryRow = db.prepare(`SELECT section_id FROM playlist_track WHERE playlist_id = ? AND track_id = ?`).get(gig, tracks[0]) as { section_id: string } | null;
assert(entryRow?.section_id === section, `the track is in the gig section on the laptop: ${JSON.stringify(entryRow)}`);
const j1 = fixtureDeps.log.journal.slice(journalBefore1);
assert(j1.length >= 3 && j1.every((j) => j.origin === 'phone'), `journaled with origin phone: ${JSON.stringify(j1.map((j) => [j.kind, j.origin]))}`);
assert(j1.some((j) => j.kind === 'track' && (j.body as { action: string }).action === 'star'), 'star in the history log');
assert(j1.some((j) => j.kind === 'track' && (j.body as { action: string }).action === 'note'), 'note in the history log');
assert(j1.some((j) => j.kind === 'playlist' && j.id === gig), 'gig entry in the playlist history log');
const owned1 = fixtureDeps.log.ownedTracks.slice(ownedBefore1).filter((ids) => ids.includes(tracks[0]));
assert(owned1.length === 2, `managed-file writes asked for the starred and noted track: ${JSON.stringify(fixtureDeps.log.ownedTracks.slice(ownedBefore1))}`);
assert((await call('GET', '/api/cloud/v1/status', { token: phone })).data.waitingForMac === 0, 'acknowledged: nothing waiting');

// ---------------------------------------------------------------------------------------------
// 2. A laptop edit shows on the phone within one tick.
advance(5_000);
laptopEdit({ type: 'track.note', trackId: tracks[1], note: 'from the laptop' });
assert((await cloudNote(tracks[1])) !== 'from the laptop', 'not on the phone before the tick');
await sync.tick();
assert(outboxCount(db) === 0, 'the laptop edit left the outbox');
assert((await cloudNote(tracks[1])) === 'from the laptop', 'the laptop edit shows on the phone after one tick');

// ---------------------------------------------------------------------------------------------
// 3a. Same fact on both sides, the laptop's newer. The laptop's clock says T+20 and its edit is
// queued, unsent, when the phone acts with the cloud's clock at T+10 (clocks a little apart).
// The cloud applies the phone's action "as the person, now": stamped T+10, bumped only past facts
// the cloud has seen, and it hasn't seen the laptop's yet. On the tick the laptop's T+20 reaches
// the cloud and wins there (newer than T+10); the phone's T+10 reaches the laptop and is stale
// there. Newest wins on both: "laptop".
const t3 = T + 600_000;
setClock(t3 + 20_000);
laptopEdit({ type: 'track.note', trackId: tracks[2], note: 'laptop' });
setClock(t3 + 10_000);
assert((await call('PUT', `/api/library/tracks/${tracks[2]}/note`, { token: phone, json: { note: 'phone' } })).status === 200, 'phone notes');
assert((await cloudNote(tracks[2])) === 'phone' && outboxCount(db) === 1, 'before the tick each side has its own');
setClock(t3 + 25_000);
await sync.tick();
assert(deskTrack(tracks[2])!.note === 'laptop', `laptop keeps its newer note: ${deskTrack(tracks[2])!.note}`);
assert((await cloudNote(tracks[2])) === 'laptop', `the cloud takes the laptop's newer note: ${await cloudNote(tracks[2])}`);

// 3b. The reverse: the laptop's edit is older (T+30, queued) than the phone's (T+40). On the tick
// the laptop's is stale on the cloud and the phone's applies on the laptop: both "phone".
setClock(t3 + 30_000);
laptopEdit({ type: 'track.note', trackId: tracks[2], note: 'laptop again' });
setClock(t3 + 40_000);
assert((await call('PUT', `/api/library/tracks/${tracks[2]}/note`, { token: phone, json: { note: 'phone again' } })).status === 200, 'phone notes again');
setClock(t3 + 45_000);
await sync.tick();
assert(deskTrack(tracks[2])!.note === 'phone again', `the laptop takes the phone's newer note: ${deskTrack(tracks[2])!.note}`);
assert((await cloudNote(tracks[2])) === 'phone again', `the cloud keeps the phone's newer note: ${await cloudNote(tracks[2])}`);

// ---------------------------------------------------------------------------------------------
// 4. A snapshot swap loses no edit that arrived during the upload. The snapshot is taken through
// the edits the laptop has handled; the phone edits while it "uploads"; the swap's marker is
// below that edit, so the cloud re-applies it on top of the new copy.
advance(5_000);
await sync.pullAndApply();
const marker = Number(getState(db, 'cursor'));
const inFlight = makeSnapshot();
assert((await call('PUT', `/api/library/tracks/${tracks[1]}/bpm`, { token: phone, json: { bpm: 123 } })).status === 200, 'phone taps a tempo mid-upload');
assert((await latestEditId()) > marker, 'the phone edit is after the snapshot marker');
const swap = await cloud.fetch(new Request(`${base}/api/cloud/v1/snapshot`, {
  method: 'PUT', body: inFlight,
  headers: { authorization: `Bearer ${desktopToken}`, 'booth-migration': goodMigration, 'booth-edits-through': String(marker) },
}));
const swapBody = (await swap.json()) as { ok: boolean; reapplied: number };
assert(swap.status === 200 && swapBody.reapplied >= 1, `snapshot swapped and later edits re-applied: ${swap.status} ${JSON.stringify(swapBody)}`);
assert(deskTrack(tracks[1])!.tapped_bpm === null, 'the swapped-in copy itself lacked the edit');
const after4 = await cloudTrack(tracks[1]);
assert(after4.tapped_bpm === 123, `the phone's edit survived the swap: ${JSON.stringify(after4)}`);
assert((await cloudNote(tracks[2])) === 'phone again', 'older edits are still right after the swap');

// ---------------------------------------------------------------------------------------------
// 5. Applying the same entries twice changes nothing.
await sync.pullAndApply();
assert(deskTrack(tracks[1])!.tapped_bpm === 123, 'the laptop has the tempo');
function dump(): string {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map((t) => t.name);
  return JSON.stringify(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()]));
}
const before5 = dump();
const journalBefore5 = fixtureDeps.log.journal.length;
const ownedBefore5 = fixtureDeps.log.ownedTracks.length;
setState(db, 'cursor', '0');
const reapplied = await sync.pullAndApply();
assert(reapplied === 0, `nothing applied the second time: ${reapplied}`);
assert(dump() === before5, 'the database is unchanged after replaying every entry');
assert(fixtureDeps.log.journal.length === journalBefore5 && fixtureDeps.log.ownedTracks.length === ownedBefore5, 'no new history-log entries or file writes');
assert(Number(getState(db, 'cursor')) === (await latestEditId()), `the cursor ends back at the cloud's latest edit: ${getState(db, 'cursor')}`);

// ---------------------------------------------------------------------------------------------
// 6. A snapshot from another database version is refused; edits keep flowing.
migrationName = '000_old.sql';
assert((await sync.pushSnapshot(true)) === 'refused', 'the cloud refuses a snapshot from another version');
assert(sync.status().lastError?.includes('needs updating'), `the laptop says the cloud needs updating: ${sync.status().lastError}`);
assert((await call('PUT', `/api/library/tracks/${tracks[1]}/star`, { token: phone })).status === 200, 'the phone still edits');
advance(120_000);
requests.length = 0;
await sync.tick();
assert(!deskTrack(tracks[1])!.starred_at, 'across versions the pull pauses: the phone edit waits on the cloud');
assert(snapshotPuts() === 0 && sync.status().lastError?.includes('needs updating'), 'no rebuild for the refused version; the warning stays');
laptopEdit({ type: 'track.note', trackId: tracks[0], note: 'still flowing' });
await sync.tick();
assert(outboxCount(db) === 0 && (await cloudNote(tracks[0])) === 'still flowing', 'laptop edits still reach the cloud');
migrationName = goodMigration;
advance(61_000);
await sync.tick();
assert(sync.status().lastError === null, `the warning clears once the versions match: ${sync.status().lastError}`);
assert(deskTrack(tracks[1])!.starred_at, 'and the waiting phone edit is pulled and applied');

// ---------------------------------------------------------------------------------------------
// 7. The phone stars a track the laptop has since forgotten: skipped, reported, nothing deleted.
advance(5_000);
assert((await call('PUT', `/api/library/tracks/${doomed}/star`, { token: phone })).status === 200, 'the phone stars it (the cloud still has it)');
db.prepare(`DELETE FROM track WHERE id = ?`).run(doomed);
const counts7 = { tracks: (db.prepare(`SELECT COUNT(*) AS n FROM track`).get() as { n: number }).n, releases: (db.prepare(`SELECT COUNT(*) AS n FROM release`).get() as { n: number }).n, entries: (db.prepare(`SELECT COUNT(*) AS n FROM playlist_track`).get() as { n: number }).n };
const journalBefore7 = fixtureDeps.log.journal.length;
const missingId = await latestEditId();
await sync.tick();
assert(fixtureDeps.log.journal.length === journalBefore7, 'nothing applied for the vanished track');
assert(logs.some((l) => l.includes(`edit ${missingId} missing`)), `the skip is reported: ${logs.slice(-3).join(' | ')}`);
const after7 = { tracks: (db.prepare(`SELECT COUNT(*) AS n FROM track`).get() as { n: number }).n, releases: (db.prepare(`SELECT COUNT(*) AS n FROM release`).get() as { n: number }).n, entries: (db.prepare(`SELECT COUNT(*) AS n FROM playlist_track`).get() as { n: number }).n };
assert(JSON.stringify(after7) === JSON.stringify(counts7), `nothing else deleted: ${JSON.stringify(counts7)} → ${JSON.stringify(after7)}`);
assert(Number(getState(db, 'cursor')) === missingId, 'never retried: the cursor moved past it');

// ---------------------------------------------------------------------------------------------
// Asleep for days: 50 phone edits, then one tick applies all 50 in id order and sends one snapshot.
advance(3 * 86_400_000);
const firstSleepId = (await latestEditId()) + 1;
for (let i = 1; i <= 50; i++) {
  const r = await call('PUT', `/api/library/tracks/${tracks[i % 3]}/note`, { token: phone, json: { note: `sleep ${i}` } });
  assert(r.status === 200, `phone edit ${i}: ${r.status}`);
}
const journalBeforeSleep = fixtureDeps.log.journal.length;
requests.length = 0;
await sync.tick();
const slept = fixtureDeps.log.journal.slice(journalBeforeSleep);
assert(slept.length === 50, `all 50 applied: ${slept.length}`);
assert(slept.every((j, i) => j.origin === 'phone' && (j.body as { value: string }).value === `sleep ${i + 1}`), 'applied in id order');
assert([0, 1, 2].every((k) => deskTrack(tracks[k])!.note === `sleep ${[48, 49, 50].find((n) => n % 3 === k)}`), 'each track ends on its last note');
assert(Number(getState(db, 'cursor')) === firstSleepId + 49, 'cursor through the last of them');
assert(snapshotPuts() === 1, `exactly one snapshot: ${requests.join(', ')}`);

// ---------------------------------------------------------------------------------------------
// 8. No cloud configured: the queue gate applyLocal uses writes nothing; configured, it queues the
// applied edit with the stamp applying chose; a result that didn't apply is never queued.
const plain = makeFixture();
const nowMs = Date.now();
// A phone note a minute ahead, so the laptop's own note is stamped past it, not at its own clock.
assert(applyEdit(plain.db, { at: new Date(nowMs + 60_000).toISOString(), origin: 'phone', body: { type: 'track.note', trackId: plain.tracks[0], note: 'p' } }, plain.deps).status === 'applied', 'phone note applied');
const noteBody: EditBody = { type: 'track.note', trackId: plain.tracks[0], note: 'mine' };
const bumped = applyEdit(plain.db, { at: new Date(nowMs).toISOString(), origin: 'desktop', body: noteBody }, plain.deps);
assert(bumped.status === 'applied' && bumped.at === new Date(nowMs + 60_001).toISOString(), `the laptop's edit is stamped past the phone's: ${JSON.stringify(bumped)}`);
const missingBody: EditBody = { type: 'track.star', trackId: 'NO-SUCH-TRACK', starred: true };
const notApplied = applyEdit(plain.db, { at: new Date(nowMs).toISOString(), origin: 'desktop', body: missingBody }, plain.deps);
assert(notApplied.status === 'missing', `a missing target doesn't apply: ${notApplied.status}`);

delete process.env.BOOTH_CLOUD_URL;
delete process.env.BOOTH_CLOUD_TOKEN;
assert(cloudConfig() === null, 'no cloud configured when the variables are unset');
queueForCloud(plain.db, bumped, noteBody);
queueForCloud(plain.db, notApplied, missingBody);
assert(outboxCount(plain.db) === 0, 'with no cloud configured nothing is queued');

process.env.BOOTH_CLOUD_URL = 'http://cloud.test/';
process.env.BOOTH_CLOUD_TOKEN = 'tok';
assert(cloudConfig()?.url === 'http://cloud.test', 'configured once the variables are set (the check is live)');
queueForCloud(plain.db, notApplied, missingBody);
assert(outboxCount(plain.db) === 0, 'a result that did not apply is never queued');
queueForCloud(plain.db, bumped, noteBody);
const queued = peek(plain.db);
assert(queued.length === 1 && queued[0].at === bumped.at && JSON.stringify(queued[0].body) === JSON.stringify(noteBody), `exactly one row, carrying the applied stamp: ${JSON.stringify(queued)}`);
restoreEnv();

cloud.close();
console.log('OK: Booth Cloud keeps the Mac and the phone in step (spec behaviours 1–8)');
