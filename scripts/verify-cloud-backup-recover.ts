/**
 * Recovering a backup's key on another Mac (BOO-126 stage 4, behaviour 7),
 * against a real cloud and the local B2 stand-in. Load-bearing claims:
 *  - a recovery code unlocks the key onto the new Mac, which is saved as
 *    connected but detached, and only after the key is stored;
 *  - a code works once; a cloud-made code (from before backup was on) and a
 *    wrong code change nothing;
 *  - a detached Mac doesn't back up, turn backup on, or touch the codes;
 *  - "This is my Mac now" signs the old Mac out, makes new codes that
 *    replace the rest, and starts syncing.
 * Temp dirs, memory key stores and a scratch database only.
 *
 * Run: bun verify scripts/verify-cloud-backup-recover.ts
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Anything that reaches for the app's database gets a scratch one, never ~/.booth.
process.env.BOOTH_DB_PATH = join(mkdtempSync(join(tmpdir(), 'booth-recover-db-')), 'booth.db');
const { setEnv } = await import('../src/lib/server/env');
const { runMigrations } = await import('../src/lib/server/db/migrate');
const { CloudBackupError, createBackupClient, recoverWithCode } = await import('../src/lib/server/cloudBackup/client');
const { confirmThisMac, recoverOnThisMac } = await import('../src/lib/server/cloudBackup/detached');
const { encryptedSize } = await import('../src/lib/cloudBackupProtocol');
const { encryptPieces, newSalt } = await import('../src/lib/server/cloudBackup/format');
const { deriveKeys, objectName } = await import('../src/lib/server/cloudBackup/keys');
const { keyAccount, memoryKeyStore } = await import('../src/lib/server/cloudBackup/keystore');
const { cloudBackupState, liveCloudBackupDeps } = await import('../src/lib/server/cloudBackup/live');
const { deriveFromCode } = await import('../src/lib/server/cloudBackup/recovery');
const { enableCloudBackup } = await import('../src/lib/server/cloudBackup/setup');
const { startTestCloud } = await import('./cloud-backup-fixture');

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const tc = await startTestCloud();
try {
  // The old Mac turns backup on: eight codes made on the Mac.
  const oldDb = new Database(':memory:');
  oldDb.exec('PRAGMA foreign_keys = ON');
  runMigrations(oldDb);
  const oldKs = memoryKeyStore();
  const oldClient = createBackupClient({ url: tc.url, token: tc.desktopToken, fetch: tc.fetch });
  const on = await enableCloudBackup(oldDb, { client: oldClient, keystore: oldKs, account: keyAccount(tc.url, '/old'), cloudUrl: tc.url });
  assert(on.ok && on.codes?.length === 8, 'backup on with eight codes');
  const C = on.codes!;
  const oldKey = (await oldKs.get(keyAccount(tc.url, '/old')))!;

  // A wrong code and a cloud-made code: nothing saved, nothing stored.
  const newKs = memoryKeyStore();
  let saved: Record<string, string> = {};
  const save = (s: Record<string, string>) => { saved = { ...saved, ...s }; };
  const recover = (code: string) => recoverOnThisMac({ url: tc.url, code, deviceName: 'New Mac', keystore: newKs, dataDir: '/new', fetch: tc.fetch, save });
  const wrong = await recover('AAAA-BBBB-CCCC-DDDD');
  assert(!wrong.ok && wrong.error === 'wrong_code' && !Object.keys(saved).length, 'a wrong code changes nothing');
  const old = await recover(tc.setupCodes[0]);
  assert(!old.ok && old.error === 'wrong_code' && !Object.keys(saved).length && !(await newKs.get(keyAccount(tc.url, '/new'))), 'a code from before backup was on changes nothing');
  tc.setDown(true);
  const down = await recover(C[2]);
  tc.setDown(false);
  assert(!down.ok && down.error === 'unreachable' && !Object.keys(saved).length, 'an unreachable cloud changes nothing');

  // The real thing.
  const res = await recover(C[2]);
  assert(res.ok, `recovered: ${JSON.stringify(res)}`);
  const newKey = await newKs.get(keyAccount(tc.url, '/new'));
  assert(newKey && Buffer.compare(Buffer.from(newKey), Buffer.from(oldKey)) === 0, 'the key unlocked onto the new Mac');
  assert(saved.BOOTH_CLOUD_DETACHED === '1' && saved.BOOTH_CLOUD_URL === tc.url && saved.BOOTH_CLOUD_TOKEN, 'saved as connected and detached');
  const again = await recoverOnThisMac({ url: tc.url, code: C[2], deviceName: 'Another', keystore: memoryKeyStore(), dataDir: '/x', fetch: tc.fetch, save: () => fail('saved on a spent code') });
  assert(!again.ok && again.error === 'wrong_code', 'a code works once');
  const newClient = createBackupClient({ url: tc.url, token: saved.BOOTH_CLOUD_TOKEN, fetch: tc.fetch });

  // Detached: reads work, nothing writes.
  assert((await newClient.snapshots()) !== null, 'a detached Mac can read');
  const denied = await newClient.replaceRecovery([]).then(() => null, (e) => e);
  assert(denied instanceof CloudBackupError && denied.code === 'detached', 'the cloud refuses writes from a detached Mac');
  for (const [k, v] of Object.entries(saved)) setEnv(k, v);
  const st = cloudBackupState();
  assert(!st.online && /restored from Booth Cloud/.test(st.problem ?? ''), `backup state says restored: ${JSON.stringify(st)}`);
  const requestsBefore = tc.fake.requests.length;
  assert((await liveCloudBackupDeps(oldDb)) === 'offline', 'no backup run on a detached Mac');
  const en = await enableCloudBackup(oldDb, { client: newClient, keystore: newKs, account: keyAccount(tc.url, '/new'), cloudUrl: tc.url, detached: true });
  assert(!en.ok && 'error' in en && /restored/.test(en.error), 'turning backup on is refused while detached');
  assert(tc.fake.requests.length === requestsBefore, 'and storage was never contacted');

  // "This is my Mac now".
  let synced = false;
  const confirmed = await confirmThisMac({ client: newClient, key: newKey, save, startSync: () => { synced = true; } });
  assert(confirmed.codes.length === 8 && saved.BOOTH_CLOUD_DETACHED === '' && synced, 'confirmed: eight new codes, flag cleared, syncing');
  const oldNow = await oldClient.state().then(() => 'ok', (e) => e);
  assert(oldNow instanceof CloudBackupError && oldNow.code === 'refused', `the old Mac is signed out: ${String(oldNow)}`);
  const keys = deriveKeys(newKey);
  const plain = new TextEncoder().encode('a small Booth-made file');
  const name = objectName(keys, 'f', 'ab'.repeat(32));
  const salt = newSalt();
  const up = await newClient.upload(name, encryptedSize(plain.length), (from, to) => encryptPieces(keys, name, salt, plain, { fromPiece: from, toPiece: to, totalLength: plain.length }));
  assert(up.result === 'uploaded', 'the new Mac can upload');
  const oldCode = await recoverWithCode(tc.url, (await deriveFromCode(C[0])).proof, 'X', tc.fetch).then(() => 'ok', (e) => e);
  assert(oldCode instanceof CloudBackupError, 'the old codes stop working');
  const fresh = await recoverOnThisMac({ url: tc.url, code: confirmed.codes[5], deviceName: 'Third', keystore: memoryKeyStore(), dataDir: '/third', fetch: tc.fetch, save: () => {} });
  assert(fresh.ok, 'a new code recovers');
} finally {
  tc.stop();
}

console.log('OK');
