/**
 * Restoring from Booth Cloud (BOO-126 stage 4), against a real cloud and the
 * local B2 stand-in. Load-bearing claims:
 *  - missing files come back byte for byte where they were, with their
 *    modified time, and nothing else is touched; two files sharing one audio
 *    object come back with their own tags;
 *  - a tampered, truncated or swapped object fails that file, tried twice,
 *    and nothing is placed; a file already at the target is never overwritten;
 *  - a stopped restore carries on without downloading finished files again;
 *  - a restored file doesn't look new to the analysis queue.
 * Temp dirs only; nothing touches the real library.
 *
 * Run: bun verify scripts/verify-cloud-backup-restore.ts
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { addCloudDestination } from '../src/lib/server/backup/library';
import { createBackupClient } from '../src/lib/server/cloudBackup/client';
import { deriveKeys } from '../src/lib/server/cloudBackup/keys';
import { ALREADY_THERE, missingInCloud, restoreFiles, type RestoreDeps } from '../src/lib/server/cloudBackup/restore';
import { isBackupRunning, startRestore } from '../src/lib/server/backup/runner';
import { runCloudBackup, type CloudBackupDeps } from '../src/lib/server/cloudBackup/run';
import { collate } from '../src/lib/server/library/collate';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { readTags } from '../src/lib/server/library/tags';
import { writeTags } from '../src/lib/server/library/tag_writer';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';
import { startTestCloud, type TestCloud } from './cloud-backup-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

if (Bun.spawnSync(['ffmpeg', '-version']).exitCode !== 0) {
  console.log('SKIP: ffmpeg not found');
  process.exit(0);
}
const started = Date.now();
const tmp = mkdtempSync(join(tmpdir(), 'booth-cloud-restore-'));
function ffmpeg(...args: string[]) {
  const r = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', ...args]);
  if (r.exitCode !== 0) fail(`ffmpeg ${args.join(' ')}: ${r.stderr.toString()}`);
}
const TAGS = ['Zebulon Quartzfield', 'Marrowgate Sessions', 'Velvet Ampersand', 'Oblique Turnstile'];
const sha256File = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const keys = deriveKeys(new Uint8Array(32).fill(7));

/** A fixture library under `root`: three tones (one in a subfolder), a retagged duplicate, a short WAV. */
async function buildFixture(root: string) {
  const lib = join(root, 'Music');
  mkdirSync(join(lib, 'Sub'), { recursive: true });
  const f = (n: string) => join(lib, n);
  const mp3 = (n: string, hz: number, title: string) =>
    ffmpeg('-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=3`, '-metadata', `title=${title}`, '-metadata', `artist=${TAGS[0]}`, '-metadata', `album=${TAGS[1]}`, '-c:a', 'libmp3lame', '-id3v2_version', '3', f(n));
  mp3('tone-a.mp3', 330, 'Tone Alpha');
  mp3('Sub/tone-b.mp3', 440, 'Tone Beta');
  mp3('tone-c.mp3', 550, 'Tone Gamma');
  copyFileSync(f('tone-a.mp3'), f('tone-a-dup.mp3'));
  await writeTags(f('tone-a-dup.mp3'), { names: { title: TAGS[2], artist: TAGS[3] } });
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=220:duration=2', '-c:a', 'pcm_s16le', f('short.wav'));
  // A modified time with a fraction over half a millisecond: the analysis queue and the file list round it differently.
  utimesSync(f('tone-a.mp3'), 1_700_000_000, 1_700_000_000.1237);
  const files = ['tone-a.mp3', 'Sub/tone-b.mp3', 'tone-c.mp3', 'tone-a-dup.mp3', 'short.wav'];
  return { lib, f, files };
}

async function syncLibrary(db: Database, f: (n: string) => string, files: string[]) {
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
}

function backupDeps(tc: TestCloud, db: Database, root: string, lib: string): CloudBackupDeps {
  const artwork = join(root, 'artwork');
  const analysis = join(root, 'analysis');
  mkdirSync(artwork, { recursive: true }); mkdirSync(analysis, { recursive: true });
  const logs = { annotations: join(root, 'annotations.log'), playlists: join(root, 'playlists.log') };
  return {
    client: createBackupClient({ url: tc.url, token: tc.desktopToken, fetch: tc.fetch }),
    keys,
    snapshotDb: (to) => db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`),
    logs,
    extraRoots: { artwork, analysis },
    places: [{ name: 'Music', path: lib }],
  };
}
const restoreDeps = (client: CloudBackupDeps['client'], extra: Partial<RestoreDeps> = {}): RestoreDeps => ({ client, keys, fingerprint: audioFingerprint, ...extra });
const getsFor = (tc: TestCloud, name: string) => tc.fake.requests.filter((r) => r.method === 'GET' && r.path.endsWith(`/${name}`)).length;
const partsLeft = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? partsLeft(join(dir, e.name)) : e.name.includes('booth-part') ? [e.name] : []));

// --- behaviour 6: missing files come back ---------------------------------------------------------
{
  const tc = await startTestCloud();
  try {
    const root = join(tmp, 'old');
    const { lib, f, files } = await buildFixture(root);
    const db = new Database(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    runMigrations(db);
    await syncLibrary(db, f, files);
    const id = (n: string) => (db.prepare(`SELECT id FROM audio_file WHERE path = ?`).get(f(n)) as { id: string }).id;
    const row = (n: string) => db.prepare(`SELECT present, missing_since FROM audio_file WHERE id = ?`).get(id(n)) as { present: number; missing_since: string | null };
    // Analysis as the queue records it: size, and modified time rounded to nearest.
    for (const n of files) {
      const st = statSync(f(n));
      db.prepare(`INSERT INTO file_analysis (file_id, version, status, file_size, file_mtime_ms) VALUES (?, 1, 'ok', ?, ?)`).run(id(n), st.size, Math.round(st.mtimeMs));
    }
    const d = addCloudDestination(db, tc.url);
    const bdeps = backupDeps(tc, db, root, lib);
    const b = await runCloudBackup(db, bdeps, { destinationId: d.id });
    assert(b.state === 'done' && b.failed.length === 0, `backed up: ${b.state} ${b.error ?? ''}`);
    const rdeps = restoreDeps(bdeps.client);
    const record = (n: string) => db.prepare(`SELECT audio_name, tags_name FROM cloud_file WHERE file_id = ?`).get(id(n)) as { audio_name: string; tags_name: string };

    const before = Object.fromEntries(files.map((n) => [n, { sha: sha256File(f(n)), mtime: Math.floor(statSync(f(n)).mtimeMs) }]));
    const lose = (...ns: string[]) => {
      for (const n of ns) {
        rmSync(f(n), { force: true });
        db.prepare(`UPDATE audio_file SET present = 0, missing_since = '2026-12-05T00:00:00Z' WHERE id = ?`).run(id(n));
      }
    };
    const back = (n: string) => existsSync(f(n)) && sha256File(f(n)) === before[n].sha && Math.floor(statSync(f(n)).mtimeMs) === before[n].mtime;

    // Two files sharing one audio object, and one whose folder is gone.
    lose('tone-a.mp3', 'tone-a-dup.mp3', 'Sub/tone-b.mp3');
    rmSync(join(lib, 'Sub'), { recursive: true });
    const untouched = statSync(f('tone-c.mp3')).mtimeMs;
    const r1 = await restoreFiles(db, rdeps, { kind: 'missing', fileIds: [id('tone-a.mp3'), id('tone-a-dup.mp3'), id('Sub/tone-b.mp3')] });
    assert(r1.state === 'done' && r1.restored === 3 && r1.failed.length === 0, `three restored: ${JSON.stringify(r1)}`);
    for (const n of ['tone-a.mp3', 'tone-a-dup.mp3', 'Sub/tone-b.mp3']) assert(back(n), `${n} byte-identical with its modified time`);
    assert(row('tone-a.mp3').present === 1 && row('tone-a.mp3').missing_since === null, 'present again');
    assert(statSync(f('tone-c.mp3')).mtimeMs === untouched, 'other files untouched');
    assert((await readTags(f('tone-a-dup.mp3'))).title === TAGS[2] && (await readTags(f('tone-a.mp3'))).title === 'Tone Alpha', 'each comes back with its own tags');
    // Nothing looks new to the analysis queue (its own test: size and rounded modified time).
    for (const n of ['tone-a.mp3', 'tone-a-dup.mp3']) {
      const a = db.prepare(`SELECT file_size, file_mtime_ms FROM file_analysis WHERE file_id = ?`).get(id(n)) as { file_size: number; file_mtime_ms: number };
      const st = statSync(f(n));
      assert(a.file_size === st.size && a.file_mtime_ms === Math.round(st.mtimeMs), `${n} needs no analysis: ${a.file_mtime_ms} vs ${st.mtimeMs}`);
    }
    const run = db.prepare(`SELECT kind, state, restored FROM restore_run ORDER BY started_at DESC LIMIT 1`).get() as { kind: string; state: string; restored: number };
    assert(run.kind === 'missing' && run.state === 'done' && run.restored === 3, 'run recorded');

    // Something already at the target: left alone, reported.
    lose('tone-c.mp3');
    writeFileSync(f('tone-c.mp3'), 'not the file');
    const r2 = await restoreFiles(db, rdeps, { kind: 'missing', fileIds: [id('tone-c.mp3')] });
    assert(r2.restored === 0 && r2.failed[0]?.error === ALREADY_THERE && readFileSync(f('tone-c.mp3'), 'utf8') === 'not the file', 'an existing file is never overwritten');
    rmSync(f('tone-c.mp3'));

    // A folder that can't be made: that file fails, the run carries on.
    writeFileSync(join(lib, 'blocker'), 'a file where a folder should be');
    const cId = id('tone-c.mp3');
    db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`).run(join(lib, 'blocker', 'tone-c.mp3'), cId);
    lose('short.wav');
    const r3 = await restoreFiles(db, rdeps, { kind: 'missing', fileIds: [cId, id('short.wav')] });
    assert(r3.state === 'done' && r3.restored === 1 && r3.failed.length === 1 && /folder/.test(r3.failed[0].error), `blocked folder is one failure: ${JSON.stringify(r3)}`);
    assert(back('short.wav'), 'the whole-stored WAV comes back');
    db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`).run(f('tone-c.mp3'), cId);
    rmSync(join(lib, 'blocker'));

    // Behaviour 4: tampered objects fail, are tried twice, and nothing is placed.
    const bName = record('Sub/tone-b.mp3').audio_name;
    const cName = record('tone-c.mp3').audio_name;
    const good = tc.fake.objects.get(bName)!;
    const tamper: [string, Uint8Array][] = [
      ['truncated', good.subarray(0, good.length - 100)],
      ['a byte flipped', (() => { const x = new Uint8Array(good); x[x.length >> 1] ^= 1; return x; })()],
      ['swapped with another object', tc.fake.objects.get(cName)!],
    ];
    for (const [what, bytes] of tamper) {
      lose('Sub/tone-b.mp3');
      tc.fake.objects.set(bName, bytes);
      const gets = getsFor(tc, bName);
      const r = await restoreFiles(db, rdeps, { kind: 'missing', fileIds: [id('Sub/tone-b.mp3')] });
      assert(r.restored === 0 && r.failed.length === 1, `${what}: reported as failed (${JSON.stringify(r.failed)})`);
      assert(!existsSync(f('Sub/tone-b.mp3')) && partsLeft(lib).length === 0, `${what}: nothing placed, nothing left beside it`);
      assert(getsFor(tc, bName) - gets === 2, `${what}: tried twice (${getsFor(tc, bName) - gets} downloads)`);
    }
    tc.fake.objects.set(bName, good);

    // Stopped after the first file, then carried on: the first isn't downloaded again.
    lose('tone-c.mp3');
    let ticks = 0;
    const rs = await restoreFiles(db, restoreDeps(bdeps.client, { concurrency: 1 }), {
      kind: 'missing', fileIds: [id('tone-c.mp3'), id('Sub/tone-b.mp3')], shouldStop: () => ticks >= 1, onProgress: () => { ticks++; },
    });
    assert(rs.state === 'stopped' && rs.restored === 1 && back('tone-c.mp3') && !existsSync(f('Sub/tone-b.mp3')), `stopped after one: ${JSON.stringify(rs)}`);
    const cGets = getsFor(tc, cName);
    const rc = await restoreFiles(db, rdeps, { kind: 'missing', fileIds: [id('tone-c.mp3'), id('Sub/tone-b.mp3')] });
    assert(rc.state === 'done' && rc.skipped === 1 && rc.restored === 1 && back('Sub/tone-b.mp3'), `carried on: ${JSON.stringify(rc)}`);
    assert(getsFor(tc, cName) === cGets, 'the finished file was not downloaded again');

    // What's offered: missing, backed up, not excluded.
    assert(missingInCloud(db).files === 0, 'nothing missing now');
    lose('tone-c.mp3', 'short.wav', 'tone-a.mp3');
    db.prepare(`UPDATE audio_file SET excluded = 1 WHERE id = ?`).run(id('short.wav'));
    db.prepare(`DELETE FROM cloud_file WHERE file_id = ?`).run(id('tone-a.mp3'));
    const m = missingInCloud(db);
    assert(m.files === 1 && m.fileIds[0] === id('tone-c.mp3') && m.releases === 1 && m.bytes > 0, `only the backed-up, included missing file is offered: ${JSON.stringify(m)}`);

    // The runner's one slot: a second start while one runs is refused; the default is every missing file.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let done: Awaited<ReturnType<typeof restoreFiles>> | null = null;
    assert(startRestore(db, { kind: 'missing', onDone: (r) => { done = r; } }, { restoreDeps: async () => { await gate; return rdeps; } }), 'restore starts');
    assert(isBackupRunning() && !startRestore(db, { kind: 'missing' }, { restoreDeps: async () => rdeps }), 'a second start is refused while one runs');
    release();
    while (isBackupRunning()) await Bun.sleep(20);
    assert(done !== null && (done as { restored: number }).restored === 1 && back('tone-c.mp3'), `the runner restored the missing file: ${JSON.stringify(done)}`);
  } finally {
    tc.stop();
  }
}

console.log(`OK (${((Date.now() - started) / 1000).toFixed(1)} s)`);
