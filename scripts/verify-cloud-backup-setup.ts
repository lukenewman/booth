/**
 * Turning Booth Cloud backup on and off, and when it runs by itself
 * (BOO-125 stage 3), against a real cloud. Load-bearing claims:
 *  - turning on makes the key and eight new recovery codes, which replace the
 *    cloud's own; turning off and on again with the same key makes none;
 *  - with the key gone from the Keychain nothing is made: runs need a code,
 *    and turning on asks for one; a right code brings the key back (and new
 *    codes, since one was spent), a wrong one changes nothing;
 *  - turning off stops the destination and keeps the key;
 *  - automatic runs only when there's something to back up, at most once an
 *    hour, never while a folder backup runs.
 *
 * Run: bun verify scripts/verify-cloud-backup-setup.ts
 */
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { listDestinations } from '../src/lib/server/backup/library';
import { maybeCloudBackup } from '../src/lib/server/backup/runner';
import { createBackupClient } from '../src/lib/server/cloudBackup/client';
import { deriveKeys } from '../src/lib/server/cloudBackup/keys';
import { memoryKeyStore } from '../src/lib/server/cloudBackup/keystore';
import { deriveFromCode } from '../src/lib/server/cloudBackup/recovery';
import { disableCloudBackup, enableCloudBackup, forgetCloudBackupRecords, loadKeys } from '../src/lib/server/cloudBackup/setup';
import { startTestCloud } from './cloud-backup-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const tc = await startTestCloud();
try {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  let recoveryPuts = 0;
  const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.method === 'PUT' && req.url.endsWith('/api/cloud/v1/recovery')) recoveryPuts++;
    return tc.fetch(req);
  }) as typeof fetch;
  const client = createBackupClient({ url: tc.url, token: tc.desktopToken, fetch: counted });
  const keystore = memoryKeyStore();
  const account = `${tc.url} /tmp/test-booth`;
  const deps = { client, keystore, account, cloudUrl: tc.url };
  const cloudDest = () => listDestinations(db).find((d) => d.kind === 'cloud');

  // First time: a key, eight codes, the cloud on with this key's check.
  const e1 = await enableCloudBackup(db, deps);
  assert(e1.ok && e1.codes?.length === 8, `codes shown once: ${JSON.stringify(e1)}`);
  const key = await keystore.get(account);
  assert(key, 'key in the store');
  const st1 = await client.state();
  assert(st1.on && st1.keyCheck === deriveKeys(key).check, 'cloud on with this key’s check');
  assert(cloudDest(), 'destination active');
  const destId = cloudDest()!.id;
  const setupProof = await tc.fetch(`${tc.url}/api/cloud/v1/recover`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: tc.setupCodes[0], deviceName: 'x' }) });
  assert(setupProof.status === 403, 'the cloud’s own setup codes no longer recover');

  // Off, then on again with the same key: no new codes.
  await disableCloudBackup(db, { client });
  assert(!(await client.state()).on && !cloudDest(), 'off: cloud off, destination inactive');
  assert(await keystore.get(account), 'the key stays');
  const putsBefore = recoveryPuts;
  const e2 = await enableCloudBackup(db, deps);
  assert(e2.ok && e2.codes === null && recoveryPuts === putsBefore, `same key: no new codes: ${JSON.stringify(e2)}`);
  assert((await client.state()).on && cloudDest()?.id === destId, 'on again, the same destination with its records (nothing re-uploaded)');

  // The key gone from the Keychain.
  await keystore.delete(account);
  assert((await loadKeys(deps)) === 'needs_code', 'runs need a code');
  const e3 = await enableCloudBackup(db, deps);
  assert(!e3.ok && 'needsCode' in e3 && e3.needsCode, 'turning on asks for a code');
  assert((await keystore.get(account)) === null, 'no key was made');

  // A wrong code changes nothing.
  const e4 = await enableCloudBackup(db, deps, { code: 'AAAA-BBBB-CCCC-DDDD' });
  assert(!e4.ok && 'error' in e4, 'a wrong code is refused');
  assert((await keystore.get(account)) === null && JSON.stringify(await client.recoveryLeft()) === JSON.stringify({ left: 8, withKey: 8 }), 'and nothing changed');

  // A right code: the key back, new codes.
  const e5 = await enableCloudBackup(db, deps, { code: e1.codes![0] });
  assert(e5.ok && e5.codes?.length === 8, `a code brings the key back with new codes: ${JSON.stringify(e5)}`);
  const back = await keystore.get(account);
  assert(back && Buffer.compare(Buffer.from(back), Buffer.from(key)) === 0, 'the same key');
  assert(JSON.stringify(await client.recoveryLeft()) === JSON.stringify({ left: 8, withKey: 8 }), 'eight codes again');
  const oldProof = (await deriveFromCode(e1.codes![1])).proof;
  let oldWorks = true;
  try { await client.keyFromCode(oldProof); } catch { oldWorks = false; }
  assert(!oldWorks, 'the old codes were replaced');
  const k = await loadKeys(deps);
  assert(k !== 'needs_code' && k.check === deriveKeys(key).check, 'runs have their key');

  // Off keeps the key.
  await disableCloudBackup(db, { client });
  assert(!(await client.state()).on && !cloudDest() && (await keystore.get(account)), 'off: destination inactive, key kept');

  // Connecting to a new cloud forgets what the old one held.
  {
    const fid = 'F-forget';
    db.exec(`INSERT INTO audio_file (id, path, size, mtime_ms, present, excluded) VALUES ('${fid}', '/x/forget.mp3', 1, 1, 1, 0)`);
    const dId = (await enableCloudBackup(db, deps), cloudDest()!.id);
    db.prepare(`INSERT INTO cloud_file (file_id, audio_name, whole, audio_sha256, file_sha256, size, mtime_ms, backed_at) VALUES (?, 'a/x', 0, 'x', 'x', 1, 1, 'now')`).run(fid);
    db.prepare(`INSERT INTO backup_item (destination_id, file_id, size, mtime_ms, dest_path, backed_at) VALUES (?, ?, 1, 1, 'a/x', 'now')`).run(dId, fid);
    forgetCloudBackupRecords(db);
    const left = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    assert(!db.prepare(`SELECT 1 FROM backup_destination WHERE kind = 'cloud'`).get() && left('cloud_file') === 0 && left('backup_item') === 0, 'a new cloud starts with no records');
  }

  // --- automatic runs ----------------------------------------------------------------
  {
    const adb = new Database(':memory:');
    adb.exec('PRAGMA foreign_keys = ON');
    runMigrations(adb);
    let started = 0;
    const start = () => { started++; return true; };
    const on = { online: true, needsCode: false, problem: null };
    const now = new Date('2026-12-04T12:00:00Z');
    assert(!maybeCloudBackup(adb, now, { start, state: () => on }), 'no cloud destination: no run');
    const { addCloudDestination } = await import('../src/lib/server/backup/library');
    const d = addCloudDestination(adb, tc.url);
    assert(!maybeCloudBackup(adb, now, { start, state: () => on }), 'nothing to copy: no run');
    // Something to copy: a library file the cloud doesn't hold.
    adb.exec(`INSERT INTO artist (id, name) VALUES ('A1', 'A')`);
    adb.exec(`INSERT INTO release (id, title, artist_id) VALUES ('R1', 'R', 'A1')`);
    adb.exec(`INSERT INTO track (id, release_id, artist_id, title) VALUES ('T1', 'R1', 'A1', 'T')`);
    adb.exec(`INSERT INTO audio_file (id, path, size, mtime_ms, present, excluded) VALUES ('F1', '/x/1.mp3', 10, 1, 1, 0)`);
    adb.exec(`INSERT INTO source_link (source, entity_kind, external_id, entity_id, match_method) VALUES ('local', 'track', 'F1', 'T1', 'exact')`);
    assert(!maybeCloudBackup(adb, now, { start, state: () => ({ ...on, online: false }) }), 'offline: no run');
    assert(maybeCloudBackup(adb, now, { start, state: () => on }) && started === 1, 'something to copy: a run');
    adb.prepare(`INSERT INTO backup_run (id, destination_id, started_at, state) VALUES ('run1', ?, ?, 'failed')`).run(d.id, new Date(now.getTime() - 30 * 60_000).toISOString());
    assert(!maybeCloudBackup(adb, now, { start, state: () => on }), 'within an hour of the last cloud run: no run');
    assert(maybeCloudBackup(adb, new Date(now.getTime() + 31 * 60_000), { start, state: () => on }), 'an hour later: a run');
    adb.exec(`INSERT INTO backup_destination (id, kind, path) VALUES ('folder1', 'folder', '/Volumes/Drive')`);
    adb.prepare(`INSERT INTO backup_run (id, destination_id, state) VALUES ('run2', 'folder1', 'running')`).run();
    assert(!maybeCloudBackup(adb, new Date(now.getTime() + 120 * 60_000), { start, state: () => on }), 'never while a folder backup runs');
  }
} finally {
  tc.stop();
}
console.log('OK');
