/**
 * Booth Cloud's download allowance. Load-bearing:
 *  - download links are charged by the size of each held object they sign; names not held cost nothing;
 *  - in any 30 days a cloud may download at most 2.5× what it holds, or 5 GiB if that's more;
 *  - a request that would cross it is refused whole (429 download_allowance) with the day it would fit;
 *  - days falling out of the 30-day window free the allowance; concurrent requests can't slip past it;
 *  - on the Mac, the refusal is a CloudBackupError `allowance`; a restore or verify run stops at once
 *    with it instead of failing file after file, and fetches nothing from storage.
 *
 * Run: bun verify scripts/verify-cloud-backup-allowance.ts
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { createStorage } from '../cloud/storage';
import { DOWNLOAD_FLOOR, DOWNLOAD_MULTIPLE, DOWNLOAD_WINDOW_DAYS } from '../cloud/backupRoutes';
import { startFakeS3 } from './fake-s3';
import { startTestCloud } from './cloud-backup-fixture';
import { runMigrations } from '../src/lib/server/db/migrate';
import { addCloudDestination } from '../src/lib/server/backup/library';
import { CloudBackupError, createBackupClient } from '../src/lib/server/cloudBackup/client';
import { deriveKeys } from '../src/lib/server/cloudBackup/keys';
import { restoreFiles } from '../src/lib/server/cloudBackup/restore';
import { runCloudBackup } from '../src/lib/server/cloudBackup/run';
import { verifyCloudBackup } from '../src/lib/server/cloudBackup/verify';
import { collate } from '../src/lib/server/library/collate';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { readTags } from '../src/lib/server/library/tags';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const GiB = 1024 ** 3;
const DAY = 86_400_000;
const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const name = (kind: string, i: number) => `${kind}/${i.toString(16).padStart(64, '0')}`;

assert(DOWNLOAD_WINDOW_DAYS === 30 && DOWNLOAD_MULTIPLE === 2.5 && DOWNLOAD_FLOOR === 5 * GiB, 'the allowance is 2.5× held, at least 5 GiB, per 30 days');

// --- The cloud's side, on a moving clock -------------------------------------------------------
const creds = { accessKeyId: 'AKIAFAKEFAKEFAKE', secretAccessKey: 'fake-secret-not-real', bucket: 'booth-test', region: 'us-west-004' };
const fake = startFakeS3(creds);
const storage = createStorage({ endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: creds.secretAccessKey });
const day0 = Date.parse('2026-12-01T12:00:00Z');
let clock = new Date(day0);
const at = (d: number) => new Date(day0 + d * DAY);

async function cloudWith(objects: { name: string; size: number }[]) {
  const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-allowance-'));
  const cloud = createCloud({ dataDir, migrationsDir, setupSecret: SECRET, storage, now: () => clock });
  const call = async (path: string, json: unknown, token?: string) => {
    const res = await cloud.fetch(new Request('http://cloud.test/api/cloud/v1' + path, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(json),
    }));
    return { status: res.status, data: (await res.json()) as any };
  };
  const setup = await call('/setup', { secret: SECRET, deviceName: 'Mac' });
  assert(setup.status === 200, 'setup');
  const token = setup.data.token as string;
  const db = new Database(join(dataDir, 'cloud.db'));
  for (const o of objects) db.prepare(`INSERT INTO backup_object (name, size, uploaded_at) VALUES (?, ?, ?)`).run(o.name, o.size, clock.toISOString());
  db.close();
  return { cloud, download: (names: string[]) => call('/backup/download', { names }, token) };
}

{
  // Ten 1 GiB objects held: 25 GiB in any 30 days.
  const objs = Array.from({ length: 10 }, (_, i) => ({ name: name('a', i), size: GiB }));
  const all = objs.map((o) => o.name);
  const c = await cloudWith(objs);
  try {
    clock = at(0);
    const a = await c.download([...all, name('a', 99)]);
    assert(a.status === 200 && Object.keys(a.data.urls).length === 10, `links within the allowance: ${a.status}`);
    clock = at(5);
    assert((await c.download(all)).status === 200, 'a second whole library, day 5');
    clock = at(10);
    const over = await c.download(all.slice(0, 6));
    assert(over.status === 429 && over.data.error === 'download_allowance', `crossing it is refused: ${over.status} ${JSON.stringify(over.data)}`);
    assert(over.data.until === at(30).toISOString().slice(0, 10), `until the day the day-0 downloads fall out: ${over.data.until}`);
    assert(over.data.urls === undefined, 'refused whole, no links');
    const free = await c.download([name('a', 98), name('t', 1)]);
    assert(free.status === 200 && Object.keys(free.data.urls).length === 0, 'names not held cost nothing, even when spent');
    assert((await c.download(all.slice(0, 5))).status === 200, 'exactly up to the allowance is fine');
    assert((await c.download(all.slice(0, 1))).status === 429, 'one more is not');
    const tooBig = await c.download(all.slice(0, 1));
    assert(tooBig.data.until === at(30).toISOString().slice(0, 10), 'still day 30');
    clock = at(29);
    assert((await c.download(all.slice(0, 1))).status === 429, 'day 29: still inside the window');
    clock = at(30);
    const back = await c.download(all);
    assert(back.status === 200, `day 30: the day-0 downloads have fallen out: ${back.status} ${JSON.stringify(back.data)}`);
    // Day 5 (10) + day 10 (5) + day 30 (10) = 25: spent again. Concurrent requests can't slip past.
    clock = at(36);
    const racers = await Promise.all([c.download(all.slice(0, 4)), c.download(all.slice(4, 8)), c.download(all.slice(0, 4))]);
    const won = racers.filter((r) => r.status === 200).length;
    assert(won === 2, `day 36, 10 GiB free: two of three 4 GiB requests go through, not ${won}`);
  } finally {
    c.cloud.close();
  }
}

{
  // A small library still gets 5 GiB.
  clock = at(0);
  const c = await cloudWith([{ name: name('a', 1), size: GiB }]);
  try {
    for (let i = 0; i < 5; i++) assert((await c.download([name('a', 1)])).status === 200, `floor: download ${i + 1} of 5`);
    const r = await c.download([name('a', 1)]);
    assert(r.status === 429 && r.data.until === at(30).toISOString().slice(0, 10), `floor: the sixth is refused: ${r.status}`);
  } finally {
    c.cloud.close();
  }
}
fake.stop();

// --- The Mac's side: a refused restore and verify stop at once -----------------------------------
if (Bun.spawnSync(['ffmpeg', '-version']).exitCode !== 0) {
  console.log('SKIP (Mac side): ffmpeg not found');
  console.log('OK: the cloud charges download links against a 30-day allowance');
  process.exit(0);
}
{
  const tc = await startTestCloud();
  const root = mkdtempSync(join(tmpdir(), 'booth-allowance-mac-'));
  try {
    const lib = join(root, 'Music');
    mkdirSync(lib, { recursive: true });
    const files = ['one.mp3', 'two.mp3'];
    for (const [i, n] of files.entries()) {
      const r = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${330 + i * 110}:duration=2`, '-c:a', 'libmp3lame', join(lib, n)]);
      assert(r.exitCode === 0, 'ffmpeg');
    }
    const db = new Database(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    runMigrations(db);
    const built = await buildLocalResult(db, {
      catalogs: [{
        id: 'music',
        releases: files.map((n) => ({ externalId: `rel-${n}`, title: `Release ${n}`, artist: 'Test Artist', year: 2020 })),
        tracks: files.map((n, i) => ({ catalogId: `P${i}`, path: join(lib, n), track: { title: n, artist: 'Test Artist', album: `Release ${n}`, position: '1', releaseExternalId: `rel-${n}`, facets: {} } })),
      }],
      boothFiles: [],
      groupIdFor: releaseIdForTags,
    }, { fingerprint: audioFingerprint, readTags });
    collate(db, 'local', { tracks: built.tracks, releases: built.releases });
    const keys = deriveKeys(new Uint8Array(32).fill(7));
    const client = createBackupClient({ url: tc.url, token: tc.desktopToken, fetch: tc.fetch });
    const artwork = join(root, 'artwork'), analysis = join(root, 'analysis');
    mkdirSync(artwork); mkdirSync(analysis);
    const d = addCloudDestination(db, tc.url);
    const b = await runCloudBackup(db, {
      client, keys,
      snapshotDb: (to) => db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`),
      logs: { annotations: join(root, 'a.log'), playlists: join(root, 'p.log') },
      extraRoots: { artwork, analysis },
      places: [{ name: 'Music', path: lib }],
    }, { destinationId: d.id });
    assert(b.state === 'done' && b.failed.length === 0, `backed up: ${b.state} ${b.error ?? ''}`);

    // Spend the allowance.
    const cdb = new Database(join(tc.dataDir, 'cloud.db'));
    cdb.prepare(`INSERT INTO backup_download (day, bytes) VALUES (?, ?)`).run(new Date().toISOString().slice(0, 10), 1000 * GiB);
    cdb.close();

    const anyName = (db.prepare(`SELECT audio_name FROM cloud_file LIMIT 1`).get() as { audio_name: string }).audio_name;
    try {
      await client.downloadUrls([anyName]);
      fail('downloadUrls should be refused');
    } catch (e) {
      assert(e instanceof CloudBackupError && e.code === 'allowance', `the client calls it allowance: ${e instanceof CloudBackupError ? e.code : e}`);
      assert(/download allowance/.test(e.message) && /\d/.test(e.message), `the message names the allowance and a date: ${e.message}`);
    }

    const ids = (db.prepare(`SELECT id FROM audio_file ORDER BY path`).all() as { id: string }[]).map((r) => r.id);
    for (const n of files) rmSync(join(lib, n));
    db.prepare(`UPDATE audio_file SET present = 0, missing_since = '2026-12-05T00:00:00Z'`).run();
    const gets = () => tc.fake.requests.filter((r) => r.method === 'GET' && !r.query.includes('list-type')).length;
    const before = gets();
    const r = await restoreFiles(db, { client, keys, fingerprint: audioFingerprint, concurrency: 1 }, { kind: 'missing', fileIds: ids });
    assert(r.state === 'failed' && /download allowance/.test(r.error ?? ''), `restore stops with the allowance: ${r.state} ${r.error}`);
    assert(r.restored === 0 && r.failed.length <= 1, `at most the first file is marked, not every one: ${r.failed.length}`);
    assert(files.every((n) => !existsSync(join(lib, n))), 'nothing placed');
    assert(gets() === before, 'nothing fetched from storage');

    const v = await verifyCloudBackup(db, { client, keys, fingerprint: audioFingerprint }, { destinationId: d.id, mode: 'all' });
    assert(v.state === 'failed' && /download allowance/.test(v.error ?? '') && v.filesChecked === 0 && v.failed.length === 0, `verify stops with the allowance: ${v.state} ${v.error} ${v.failed.length}`);
  } finally {
    tc.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
console.log('OK: download links are charged against a 30-day allowance; restore and verify stop when it is spent');
