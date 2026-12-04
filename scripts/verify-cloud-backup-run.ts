/**
 * Backing up to Booth Cloud (BOO-125 stage 3), against a real cloud and the
 * local B2 stand-in. Load-bearing claims:
 *  - Booth Cloud is a kind of backup destination; it's online only when the
 *    live cloud state says so, and the folder runner refuses it;
 *  - each distinct recording's audio goes up once and every file's tags
 *    separately; a second run uploads nothing but the snapshot and logs; a
 *    retag uploads only a tag object;
 *  - an interrupted first backup resumes with only the missing parts; a part
 *    upload whose file's layout moved is aborted and started over with a new
 *    salt;
 *  - a file that changes while it's read is skipped and picked up next run;
 *    missing and excluded files aren't uploaded and stay in use; a forgotten
 *    file's objects drop out of use;
 *  - nothing readable leaves the Mac;
 *  - the snapshot restores; status counts what's not backed up; stopping
 *    leaves a run the next one finishes; an emptied bucket ends the run before
 *    anything is uploaded.
 * Temp dirs and in-memory databases only.
 *
 * Run: bun verify scripts/verify-cloud-backup-run.ts
 */
import { Database } from 'bun:sqlite';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { addCloudDestination, backupStatus, listDestinations, runLibraryBackup, type BackupDeps } from '../src/lib/server/backup/library';
import { createBackupClient } from '../src/lib/server/cloudBackup/client';
import { decryptBytes } from '../src/lib/server/cloudBackup/format';
import { deriveKeys } from '../src/lib/server/cloudBackup/keys';
import { runCloudBackup, STORAGE_EMPTY_MESSAGE, type CloudBackupDeps } from '../src/lib/server/cloudBackup/run';
import { layoutOf } from '../src/lib/server/cloudBackup/split';
import { collate } from '../src/lib/server/library/collate';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { readTags } from '../src/lib/server/library/tags';
import { writeTags } from '../src/lib/server/library/tag_writer';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';
import { startTestCloud, type TestCloud } from './cloud-backup-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
async function assertRejects(f: () => Promise<unknown>, msg: string) {
  let threw = false;
  try { await f(); } catch { threw = true; }
  assert(threw, msg);
}

// --- the destination ------------------------------------------------------------
{
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  const deps: BackupDeps = { fingerprint: async () => 'x', snapshotDb: () => {}, freeBytes: () => 1e12 };
  const d = addCloudDestination(db, 'https://cloud.test');
  assert(d.kind === 'cloud' && !d.online, 'cloud destination is offline until the live state says otherwise');
  assert(listDestinations(db, { libraryRoots: [], cloud: { online: true, needsCode: false, problem: null } }).find((x) => x.id === d.id)!.online, 'online from the cloud state');
  assert(addCloudDestination(db, 'https://cloud.test').id === d.id, 'adding the same cloud again adopts it');
  await assertRejects(() => runLibraryBackup(db, deps, { destinationId: d.id }), 'folder runner refuses a cloud destination');
}

// --- fixtures --------------------------------------------------------------------
if (Bun.spawnSync(['ffmpeg', '-version']).exitCode !== 0) {
  console.log('SKIP the run: ffmpeg not found');
  process.exit(0);
}
const started = Date.now();
const tmp = mkdtempSync(join(tmpdir(), 'booth-cloud-run-'));
function ffmpeg(...args: string[]) {
  const r = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', ...args]);
  if (r.exitCode !== 0) fail(`ffmpeg ${args.join(' ')}: ${r.stderr.toString()}`);
}
const TAGS = ['Zebulon Quartzfield', 'Marrowgate Sessions', 'Velvet Ampersand', 'Oblique Turnstile'];
const lib = join(tmp, 'Fixture Library');
mkdirSync(lib);
const f = (n: string) => join(lib, n);
const mp3 = (n: string, hz: number, title: string) =>
  ffmpeg('-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=3`, '-metadata', `title=${title}`, '-metadata', `artist=${TAGS[0]}`, '-metadata', `album=${TAGS[1]}`, '-c:a', 'libmp3lame', '-id3v2_version', '3', f(n));
mp3('tone-a.mp3', 330, 'Tone Alpha');
mp3('tone-b.mp3', 440, 'Tone Beta');
mp3('tone-c.mp3', 550, 'Tone Gamma');
copyFileSync(f('tone-a.mp3'), f('tone-a-dup.mp3'));
await writeTags(f('tone-a-dup.mp3'), { names: { title: TAGS[2], artist: TAGS[3] } });
ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=220:duration=270', '-ac', '2', '-c:a', 'pcm_s16le', f('long.wav'));
const FILES = ['tone-a.mp3', 'tone-b.mp3', 'tone-c.mp3', 'tone-a-dup.mp3', 'long.wav'];
const artwork = join(tmp, 'artwork');
const analysis = join(tmp, 'analysis');
mkdirSync(artwork); mkdirSync(analysis);
ffmpeg('-f', 'lavfi', '-i', 'color=c=blue:s=64x64', '-frames:v', '1', join(artwork, 'cover-1.png'));
writeFileSync(join(analysis, 'wave-1.bin'), Uint8Array.from({ length: 4000 }, (_, i) => (i * 13) & 255));
writeFileSync(join(artwork, '.DS_Store'), 'skip me');
const logs = { annotations: join(tmp, 'annotations.log'), playlists: join(tmp, 'playlists.log') };
writeFileSync(logs.annotations, `{"kind":"star","title":"${TAGS[2]}"}\n`);
writeFileSync(logs.playlists, `{"kind":"playlist","name":"${TAGS[3]}"}\n`);
const keys = deriveKeys(new Uint8Array(32).fill(5));
const retag = (n: string, note: string) => writeTags(f(n), { note, names: { title: `Retitled ${note}`, artist: TAGS[0] } });

async function newLibrary(extra: string[] = []) {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  const files = [...FILES, ...extra];
  const sync = async () => {
    const built = await buildLocalResult(db, {
      catalogs: [{
        id: 'music',
        releases: files.map((n) => ({ externalId: `rel-${n}`, title: `Release ${n}`, artist: TAGS[0], year: 2020 })),
        tracks: files.map((n, i) => ({ catalogId: `P${i}`, path: f(n), track: { title: n, artist: TAGS[0], album: `Release ${n}`, position: '1', releaseExternalId: `rel-${n}`, facets: {} } })),
      }],
      boothFiles: [],
      groupIdFor: releaseIdForTags,
    }, { fingerprint: audioFingerprint, readTags });
    collate(db, 'local', { tracks: built.tracks, releases: built.releases });
  };
  await sync();
  return { db, sync };
}
const fileId = (db: Database, n: string) => (db.prepare(`SELECT id FROM audio_file WHERE path = ?`).get(f(n)) as { id: string }).id;
const count = (tc: TestCloud, prefix: string) => [...tc.fake.objects.keys()].filter((k) => k.startsWith(prefix)).length;
const puts = (tc: TestCloud) => tc.fake.requests.filter((r) => r.method === 'PUT').length;
const partPuts = (tc: TestCloud) => tc.fake.requests.filter((r) => r.method === 'PUT' && r.query.includes('partNumber')).length;
function depsFor(tc: TestCloud, db: Database, fetchImpl?: typeof fetch): CloudBackupDeps {
  return {
    client: createBackupClient({ url: tc.url, token: tc.desktopToken, fetch: fetchImpl ?? tc.fetch }),
    keys,
    snapshotDb: (to) => db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`),
    logs,
    extraRoots: { artwork, analysis },
    places: [{ name: 'Music', path: lib }],
  };
}
const online = { online: true, needsCode: false, problem: null };

// --- behaviour 1: backing up, and what goes up again ----------------------------------------------
{
  const tc = await startTestCloud();
  try {
    const { db, sync } = await newLibrary();
    const d = addCloudDestination(db, tc.url);
    const deps = depsFor(tc, db);
    const r1 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r1.state === 'done' && r1.failed.length === 0, `first run done: ${r1.state} ${r1.error ?? ''} ${JSON.stringify(r1.failed)}`);
    assert(r1.audioUploaded === 4 && r1.tagsUploaded === 4, `each distinct audio once; every file's tags: ${r1.audioUploaded} audio, ${r1.tagsUploaded} tags`);
    assert(count(tc, 'a/') === 3 && count(tc, 'w/') === 1 && count(tc, 't/') === 4 && count(tc, 'f/') === 2 && count(tc, 'db/') === 1 && count(tc, 'log/') === 2,
      `what is stored: ${['a/', 'w/', 't/', 'f/', 'db/', 'log/'].map((k) => `${k}${count(tc, k)}`).join(' ')}`);
    const dupRow = db.prepare(`SELECT audio_name, tags_name FROM cloud_file WHERE file_id = ?`).get(fileId(db, 'tone-a-dup.mp3')) as { audio_name: string; tags_name: string };
    const origRow = db.prepare(`SELECT audio_name, tags_name FROM cloud_file WHERE file_id = ?`).get(fileId(db, 'tone-a.mp3')) as { audio_name: string; tags_name: string };
    assert(dupRow.audio_name === origRow.audio_name && dupRow.tags_name !== origRow.tags_name, 'the duplicate shares the audio name and keeps its own tags');
    assert(backupStatus(db, { cloud: online }).destinations.find((x) => x.destination.id === d.id)!.releasesNotBackedUp === 0, 'status: everything backed up');

    const before = puts(tc);
    const r2 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r2.state === 'done' && puts(tc) === before + 3 && r2.audioUploaded === 0 && r2.tagsUploaded === 0 && r2.extrasUploaded === 0, `nothing re-uploaded: ${puts(tc) - before} PUTs`);

    await retag('tone-b.mp3', 'one'); await retag('tone-a-dup.mp3', 'two'); await sync();
    assert(backupStatus(db, { cloud: online }).destinations.find((x) => x.destination.id === d.id)!.releasesNotBackedUp === 2, 'status: two retagged releases not backed up');
    const r3 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r3.audioUploaded === 0 && r3.tagsUploaded === 2, `retags upload only tag objects: ${r3.audioUploaded} audio, ${r3.tagsUploaded} tags`);
    assert(backupStatus(db, { cloud: online }).destinations.find((x) => x.destination.id === d.id)!.releasesNotBackedUp === 0, 'status: backed up again');

    // The snapshot restores.
    const snaps = await deps.client.snapshots();
    const newest = snaps[0];
    const url = (await deps.client.downloadUrls([newest.name])).get(newest.name)!;
    const enc = new Uint8Array(await new Response(await deps.client.fetchObject(url)).arrayBuffer());
    const restored = join(tmp, 'restored.db');
    writeFileSync(restored, Bun.gunzipSync(await decryptBytes(keys, newest.name, enc)));
    const rdb = new Database(restored, { readonly: true });
    assert((rdb.prepare(`PRAGMA integrity_check`).get() as { integrity_check: string }).integrity_check === 'ok', 'snapshot passes integrity_check');
    assert((rdb.prepare(`SELECT COUNT(*) AS n FROM cloud_file`).get() as { n: number }).n === 5, 'snapshot has the five cloud_file rows');
    assert((rdb.prepare(`SELECT path FROM backup_place WHERE name = 'Music'`).get() as { path: string } | null)?.path === lib, 'snapshot knows where the places were');
    rdb.close();
    assert(newest.logs.length === 2, 'the snapshot has its two logs');

    // Changed while reading: skipped, then picked up.
    await retag('tone-c.mp3', 'three'); await sync();
    const r4 = await runCloudBackup(db, { ...deps, afterHash: async (path) => { if (path === f('tone-c.mp3')) await retag('tone-c.mp3', 'four'); } }, { destinationId: d.id });
    assert(r4.changedWhileReading === 1 && r4.tagsUploaded === 0, `changed while reading is skipped: ${r4.changedWhileReading} changed, ${r4.tagsUploaded} tags`);
    const cRow = db.prepare(`SELECT size FROM cloud_file WHERE file_id = ?`).get(fileId(db, 'tone-c.mp3')) as { size: number };
    assert(cRow.size !== statSync(f('tone-c.mp3')).size, 'and not recorded as it is now');
    await sync();
    const r5 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r5.audioUploaded === 0 && r5.tagsUploaded === 1 && r5.changedWhileReading === 0, `next run uploads its tags: ${r5.tagsUploaded}`);

    // A stop request: the run stops, the next one finishes.
    await retag('tone-b.mp3', 'five'); await sync();
    const rs = await runCloudBackup(db, deps, { destinationId: d.id, shouldStop: () => true });
    assert(rs.state === 'stopped', `stopped: ${rs.state}`);
    const rn = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(rn.state === 'done' && rn.tagsUploaded === 1, `the next run carries on: ${rn.tagsUploaded}`);

    // Missing and excluded: not uploaded, still in use.
    await retag('tone-a.mp3', 'six');
    appendFileSync(f('long.wav'), new Uint8Array(1000));
    await sync();
    db.prepare(`UPDATE audio_file SET present = 0 WHERE id = ?`).run(fileId(db, 'tone-a.mp3'));
    db.prepare(`UPDATE audio_file SET excluded = 1 WHERE id = ?`).run(fileId(db, 'long.wav'));
    const r6 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r6.state === 'done' && r6.audioUploaded === 0 && r6.tagsUploaded === 0 && r6.nowUnused === 0, `missing and excluded: nothing uploaded, nothing unused: ${JSON.stringify({ a: r6.audioUploaded, t: r6.tagsUploaded, u: r6.nowUnused })}`);

    // Forgotten: the duplicate's row goes; its tag object drops out of use, the shared audio stays.
    db.prepare(`DELETE FROM audio_file WHERE id = ?`).run(fileId(db, 'tone-a-dup.mp3'));
    const r7 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r7.nowUnused === 1, `forgotten file: its tag object unused: ${r7.nowUnused}`);

    // Behaviour 3: nothing readable leaves the Mac.
    const needles: { what: string; bytes: Uint8Array }[] = [];
    for (const n of FILES) needles.push({ what: `file name ${n}`, bytes: new TextEncoder().encode(n) });
    for (const t of [...TAGS, 'Tone Alpha', 'Tone Beta', 'Tone Gamma']) needles.push({ what: `tag ${t}`, bytes: new TextEncoder().encode(t) });
    needles.push({ what: 'the fixture folder', bytes: new TextEncoder().encode(lib) });
    for (const r of db.prepare(`SELECT fingerprint FROM audio_file WHERE fingerprint IS NOT NULL`).all() as { fingerprint: string }[]) {
      needles.push({ what: 'a fingerprint', bytes: new TextEncoder().encode(r.fingerprint) });
    }
    for (const n of ['tone-a.mp3', 'tone-b.mp3', 'tone-c.mp3']) {
      const l = await layoutOf(f(n));
      assert(l.kind === 'split', `${n} splits`);
      const b = readFileSync(f(n));
      for (const at of [0.2, 0.5, 0.8]) {
        const o = l.audioStart + Math.floor(l.audioLength * at);
        needles.push({ what: `audio bytes of ${n}`, bytes: new Uint8Array(b.subarray(o, o + 64)) });
      }
    }
    const haystacks: { where: string; bytes: Uint8Array }[] = [];
    for (const r of tc.fake.requests) haystacks.push({ where: `request ${r.method} ${r.path}`, bytes: Buffer.concat([Buffer.from(r.path + r.query), Buffer.from(r.body)]) });
    for (const [k, v] of tc.fake.objects) haystacks.push({ where: `object ${k}`, bytes: v });
    const walkDir = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkDir(join(dir, e.name)) : [join(dir, e.name)]));
    for (const p of walkDir(tc.dataDir)) haystacks.push({ where: `cloud file ${basename(p)}`, bytes: readFileSync(p) });
    for (const h of haystacks) {
      const buf = Buffer.from(h.bytes);
      for (const n of needles) assert(buf.indexOf(Buffer.from(n.bytes)) < 0, `${n.what} found in ${h.where}`);
    }

    // An emptied bucket: the run fails before uploading anything.
    tc.fake.objects.clear();
    const beforeEmpty = puts(tc);
    const re = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(re.state === 'failed' && re.error === STORAGE_EMPTY_MESSAGE && puts(tc) === beforeEmpty, `storage empty: ${re.state} ${re.error} ${puts(tc) - beforeEmpty} PUTs`);
  } finally {
    tc.stop();
  }
}

// --- behaviour 2: an interrupted first backup, and a part upload whose file moved -------------------------
{
  const tc = await startTestCloud();
  try {
    ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=660:duration=1080', '-metadata', `title=${TAGS[2]}`, '-c:a', 'libmp3lame', '-b:a', '160k', '-id3v2_version', '3', f('big.mp3'));
    const { db, sync } = await newLibrary(['big.mp3']);
    db.prepare(`UPDATE audio_file SET present = 0 WHERE id = ?`).run(fileId(db, 'big.mp3')); // not yet
    const d = addCloudDestination(db, tc.url);
    let failPart2 = true;
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (failPart2 && req.method === 'PUT' && new URL(req.url).searchParams.get('partNumber') === '2') { failPart2 = false; tc.fake.failNext(1); }
      return tc.fetch(req);
    }) as typeof fetch;
    const deps = depsFor(tc, db, flaky);
    const r1 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r1.failed.length === 1 && r1.failed[0].path === f('long.wav'), `the WAV failed: ${JSON.stringify(r1.failed)}`);
    assert((db.prepare(`SELECT COUNT(*) AS n FROM cloud_file`).get() as { n: number }).n === 4, 'the MP3s are recorded');
    assert((db.prepare(`SELECT COUNT(*) AS n FROM cloud_upload`).get() as { n: number }).n === 1, 'the WAV’s part upload is recorded');
    const beforeParts = partPuts(tc);
    const r2 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r2.state === 'done' && r2.failed.length === 0 && r2.audioUploaded === 1 && r2.tagsUploaded === 0, `the WAV completes, no MP3 audio again: ${JSON.stringify({ a: r2.audioUploaded, t: r2.tagsUploaded, f: r2.failed })}`);
    assert(partPuts(tc) - beforeParts === 2, `only the WAV's missing parts: ${partPuts(tc) - beforeParts}`);
    assert((db.prepare(`SELECT COUNT(*) AS n FROM cloud_upload`).get() as { n: number }).n === 0, 'no part upload left on record');

    // A part upload of a big MP3, then its tags grow (the audio moves): aborted, started over with a new salt.
    db.prepare(`UPDATE audio_file SET present = 1 WHERE id = ?`).run(fileId(db, 'big.mp3'));
    const firstPart = partPuts(tc);
    const rStop = await runCloudBackup(db, deps, { destinationId: d.id, shouldStop: () => partPuts(tc) > firstPart });
    assert(rStop.state === 'stopped', `stopped mid-upload: ${rStop.state}`);
    const rec = db.prepare(`SELECT name, upload_id, salt FROM cloud_upload`).get() as { name: string; upload_id: string; salt: Uint8Array } | null;
    assert(rec && tc.fake.uploads.has(rec.upload_id), 'the big MP3’s part upload is recorded and open');
    await writeTags(f('big.mp3'), { note: 'x'.repeat(20_000), names: { title: TAGS[3], artist: TAGS[0] } });
    await sync();
    const r3 = await runCloudBackup(db, deps, { destinationId: d.id });
    assert(r3.state === 'done' && r3.audioUploaded === 1, `the big MP3 uploads: ${r3.state} ${r3.error ?? ''} ${JSON.stringify(r3.failed)}`);
    assert(!tc.fake.uploads.has(rec.upload_id), 'the recorded upload was aborted');
    const stored = tc.fake.objects.get(rec.name)!;
    assert(stored && Buffer.compare(Buffer.from(stored.subarray(16, 32)), Buffer.from(rec.salt)) !== 0, 'and the object went up under a new salt');
    assert((await decryptBytes(keys, rec.name, stored)).length === ((await layoutOf(f('big.mp3'))) as { audioLength: number }).audioLength, 'it decrypts to the audio');
  } finally {
    tc.stop();
  }
}

console.log(`OK (${((Date.now() - started) / 1000).toFixed(1)} s)`);
