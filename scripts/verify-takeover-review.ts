/**
 * What the step 6a review found, pinned. Each block reproduces a finding:
 *  C1 a sync overlapping a takeover must not lose tracks;
 *  C2 a folder-source track survives its copy (or Booth's folder) going away;
 *  I1 a folder-source track keeps its origin and date added;
 *  I2 undo leaves the track playable straight away;
 *  I3 Booth's folder must be writable and hold no music of its own;
 *  I4 a stopped run can be carried on;
 *  I5 a run that can't start doesn't stay "running";
 *  I6 taking a copy out of the library doesn't bring the original back;
 *  I7 undo never reaches outside Booth's folder;
 *  I8 undo refuses when nothing lists the original any more.
 * Temp dirs, an in-memory database and fake audio (line 1 is the "audio").
 *
 * Run: bun verify scripts/verify-takeover-review.ts
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import type { FileListDeps } from '../src/lib/server/library/fileList';
import type { FileTags } from '../src/lib/server/library/tags';
import { toTagWrite, type BoothTrackFacts } from '../src/lib/server/library/tag_schema';
import { refreshFindings, listOpenFindings, settleFinding } from '../src/lib/server/library/findings';
import { addFolderSource, listFolderSources } from '../src/lib/server/library/folders';
import { prepareBoothFolder } from '../src/lib/server/library/boothFolder';
import { withLibraryLock } from '../src/lib/server/library/lock';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { listAudioFiles } from '../src/lib/server/sources/local/ingest';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';
import { createTakeoverRun, runTakeover, type TakeoverDeps } from '../src/lib/server/takeover/engine';
import { resumableRun } from '../src/lib/server/takeover/status';
import { undoRelease } from '../src/lib/server/takeover/undo';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const audioOf = (path: string) => readFileSync(path, 'utf8').split('\n')[0];
function fakeTags(path: string): FileTags {
  const [, line2, line3] = readFileSync(path, 'utf8').split('\n');
  if (line2?.startsWith('{')) {
    const w = JSON.parse(line2) as ReturnType<typeof toTagWrite>;
    const booth: Record<string, string> = {};
    for (const [k, v] of Object.entries(w.custom)) booth[k.replace(/^BOOTH_/, '')] = v;
    return { title: w.names?.title, artist: w.names?.artist, album: w.names?.album, albumArtist: w.names?.albumArtist, year: w.names?.year, trackNumber: w.names?.trackNumber, comment: w.comment, bpm: w.bpm, booth };
  }
  return { title: line2, artist: 'Artist', album: 'Album', year: 2021, trackNumber: Number(line3), booth: {} };
}

interface Listed { pid: string; name: string; rel: string; album: string; artist: string; pos: number; title: string }

/** A fresh library in its own temp folder. */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'booth-takeover-review-'));
  const p = (n: string) => join(root, n);
  const booth = p('Parent/Booth');
  mkdirSync(booth, { recursive: true });
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  const listed: Listed[] = [];
  const hold = { gate: null as Promise<void> | null, entered: () => {} };
  const listDeps: FileListDeps = {
    async fingerprint(path) { hold.entered(); if (hold.gate) await hold.gate; return md5(audioOf(path)); },
    async readTags(path) { return fakeTags(path); },
  };
  const deps: TakeoverDeps = {
    fingerprint: async (path) => md5(audioOf(path)),
    readTags: async (path) => fakeTags(path),
    freeBytes: () => 1e12,
    async writeTags(source: string, facts: BoothTrackFacts, dest: string) {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, `${audioOf(source)}\n${JSON.stringify(toTagWrite(facts))}\n`);
      return md5(audioOf(source));
    },
  };
  const write = (n: string, audio: string, title: string, no = 1) => { mkdirSync(dirname(p(n)), { recursive: true }); writeFileSync(p(n), `${audio}\n${title}\n${no}\n`); };
  const add = (name: string, audio: string, title: string, rel: string, pos = 1) => {
    write(name, audio, title, pos);
    listed.push({ pid: `P${listed.length}`, name, rel, album: rel, artist: 'Artist', pos, title });
  };
  async function sync(opts: { offline?: string[] } = {}) {
    const folders = listFolderSources(db).map((f) => {
      const online = existsSync(f.path) && !opts.offline?.includes(f.path);
      return { root: f.path, online, files: online ? listAudioFiles(f.path) : [] };
    });
    const built = await buildLocalResult(db, {
      catalogs: [{
        id: 'music',
        releases: [...new Set(listed.map((t) => t.rel))].map((rel) => ({ externalId: rel, title: rel, artist: 'Artist', year: 2021 })),
        tracks: listed.map((t) => ({ catalogId: t.pid, path: p(t.name), track: { title: t.title, artist: t.artist, album: t.album, position: String(t.pos), releaseExternalId: t.rel, facets: {} } })),
      }],
      boothFiles: listAudioFiles(booth),
      boothRoot: booth,
      folders,
      groupIdFor: releaseIdForTags,
    }, listDeps);
    const c = collate(db, 'local', { tracks: built.tracks, releases: built.releases });
    const f = refreshFindings(db, 'r', built.fileIds, { leaveAlone: built.offlineFileIds });
    return { built, collate: c, findings: f };
  }
  const track = (title: string) => db.prepare(`SELECT id, release_id, starred_at, note FROM track WHERE title = ?`).get(title) as { id: string; release_id: string; starred_at: string | null; note: string | null } | null;
  const fileOf = (title: string) => db.prepare(`SELECT f.* FROM track t JOIN source_link sl ON sl.entity_id = t.id AND sl.source = 'local' JOIN audio_file f ON f.id = sl.external_id WHERE t.title = ?`).get(title) as { id: string; path: string; ownership: string } | null;
  const star = (title: string) => db.prepare(`UPDATE track SET starred_at = '2026-01-01', note = 'keep me' WHERE title = ?`).run(title);
  const takeOver = (title: string) => runTakeover(db, deps, createTakeoverRun(db, [track(title)!.release_id]), { root: booth });
  const facet = (id: string, key: string) => (db.prepare(`SELECT value FROM source_facets WHERE source = 'local' AND entity_id = ? AND key = ?`).get(id, key) as { value: string } | null)?.value ?? null;
  return { root, p, booth, db, listed, hold, deps, write, add, sync, track, fileOf, star, takeOver, facet };
}

// --- C1: a sync overlapping a takeover ------------------------------------------------------
{
  const w = world();
  w.add('Music/A/01 One.mp3', 'AUD1', 'One', 'relA');
  await w.sync();
  w.star('One');
  const before = w.track('One')!;
  // A new file makes the sync stop to read it; the takeover wants to flip meanwhile.
  w.add('Music/B/01 Two.mp3', 'AUD2', 'Two', 'relB');
  let open = () => {};
  w.hold.gate = new Promise<void>((r) => { open = r; });
  let inScan = () => {};
  const scanning = new Promise<void>((r) => { inScan = r; });
  w.hold.entered = inScan;
  const syncing = withLibraryLock(() => w.sync());
  await scanning;
  const run = w.takeOver('One');
  await Bun.sleep(50);
  assert(w.fileOf('One')!.ownership === 'in_place', 'a release does not flip while a sync is in flight');
  w.hold.gate = null;
  open();
  await syncing;
  const r = await run;
  assert(r.done === 1 && w.fileOf('One')!.ownership === 'booth', `the flip goes ahead once the sync is done, got ${JSON.stringify(r)}`);
  for (let i = 0; i < 3; i++) {
    const s = await w.sync();
    assert(s.collate.tracksDeleted === 0, `sync ${i} deletes nothing`);
  }
  const after = w.track('One');
  assert(after?.id === before.id && after.starred_at && after.note === 'keep me', `the track, star and note survive, got ${JSON.stringify(after)}`);
  console.log('ok C1 sync and takeover take turns');
}

// --- C2 + I1: folder-source tracks ------------------------------------------------------------
{
  const w = world();
  w.write('Folder/Album/01 Loose.mp3', 'AUD1', 'Loose', 1);
  w.write('Folder/Album/02 Other.mp3', 'AUD2', 'Other', 2);
  addFolderSource(w.db, w.p('Folder'));
  await w.sync();
  w.star('Loose');
  const t = w.track('Loose')!;
  const origin = w.facet(t.id, 'origin'), date = w.facet(t.id, 'dateAdded');
  assert(origin && date, 'scenario: a folder track with an origin and a date');
  await Bun.sleep(20); // a copy made now has a later birth time
  const r = await w.takeOver('Loose');
  assert(r.done === 1, `taken over, got ${JSON.stringify(r)}`);
  let s = await w.sync();
  assert(s.collate.tracksDeleted === 0 && w.facet(t.id, 'origin') === origin && w.facet(t.id, 'dateAdded') === date, `I1: origin and date added stay, got ${w.facet(t.id, 'origin')} ${w.facet(t.id, 'dateAdded')} (was ${origin} ${date})`);
  console.log('ok I1 origin and date stay');

  // The folder source offline: the date still stands, from the copy's own tags.
  s = await w.sync({ offline: [w.p('Folder')] });
  assert(s.collate.tracksDeleted === 0 && w.track('Loose')?.id === t.id, 'the track stays while its folder is offline');

  // One copy deleted: the track stays, with a missing finding.
  const copy = w.fileOf('Loose')!;
  const other = w.fileOf('Other')!;
  await w.takeOver('Other'); // same release: nothing more to do unless split
  const keep = w.p('copy.keep');
  renameSync(copy.path, keep);
  // Another file in Booth's folder, so the folder itself still reads as there.
  s = await w.sync();
  const t2 = w.track('Loose');
  assert(s.collate.tracksDeleted === 0 && t2?.id === t.id && t2.starred_at, `C2: a deleted copy keeps its track and star, got ${JSON.stringify(t2)} ${JSON.stringify(s.collate.tracksDeleted)}`);
  assert(listOpenFindings(w.db).some((f) => f.kind === 'missing' && f.files.some((x) => x.fileId === copy.id)), `and raises a missing finding, got ${JSON.stringify(listOpenFindings(w.db).map((f) => f.kind))}`);
  renameSync(keep, copy.path);
  await w.sync();
  assert(!listOpenFindings(w.db).some((f) => f.kind === 'missing') && other, 'it clears when the copy is back');

  // All of Booth's folder away (an unplugged drive): nothing is lost and nothing floods the list.
  renameSync(w.booth, w.booth + '-unplugged');
  s = await w.sync();
  const t3 = w.track('Loose');
  assert(s.collate.tracksDeleted === 0 && t3?.id === t.id && t3.starred_at, `C2: Booth's folder away keeps tracks and stars, got ${JSON.stringify(t3)}`);
  assert(!listOpenFindings(w.db).some((f) => f.kind === 'missing'), `and raises nothing, got ${listOpenFindings(w.db).length}`);
  renameSync(w.booth + '-unplugged', w.booth);
  s = await w.sync();
  assert(s.collate.tracksDeleted === 0 && w.fileOf('Loose')!.id === copy.id, 'back again: unchanged');
  console.log('ok C2 folder tracks survive their copies going away');
}

// --- I2: undo leaves the track playable -----------------------------------------------------------
{
  const w = world();
  w.add('Music/A/01 One.mp3', 'AUD1', 'One', 'relA');
  await w.sync();
  const key = () => (w.db.prepare(`SELECT key_value AS v FROM match_key WHERE entity_kind = 'track' AND key_type = 'file_path' AND entity_id = ?`).get(w.track('One')!.id) as { v: string }).v;
  await w.takeOver('One');
  assert(key() === w.fileOf('One')!.path, `the track plays from its copy straight after the flip, got ${key()}`);
  await undoRelease(w.db, w.deps, w.track('One')!.release_id, { root: w.booth });
  assert(key() === w.p('Music/A/01 One.mp3') && existsSync(key()), `and from the original straight after undo, got ${key()}`);
  console.log('ok I2 playable after undo');
}

// --- I3: where Booth's folder may be ---------------------------------------------------------------
{
  const w = world();
  w.write('Old iTunes/song.mp3', 'AUD1', 'Song');
  let refused = '';
  try { prepareBoothFolder(w.p('Old iTunes')); } catch (e) { refused = (e as Error).message; }
  assert(/music/i.test(refused), `a folder already holding music is refused, got "${refused}"`);
  prepareBoothFolder(w.p('New Place/Booth'));
  assert(existsSync(w.p('New Place/Booth')), 'a new folder is created');
  mkdirSync(w.p('Locked'));
  chmodSync(w.p('Locked'), 0o500);
  refused = '';
  try { prepareBoothFolder(w.p('Locked')); } catch (e) { refused = (e as Error).message; }
  chmodSync(w.p('Locked'), 0o700);
  assert(/write/i.test(refused), `an unwritable folder is refused, got "${refused}"`);
  console.log('ok I3 folder checks');
}

// --- I4 + I5: stopping, carrying on, and a run that can't start ---------------------------------------
{
  const w = world();
  w.add('Music/A/01 One.mp3', 'AUD1', 'One', 'relA');
  w.add('Music/B/01 Two.mp3', 'AUD2', 'Two', 'relB');
  await w.sync();
  const runId = createTakeoverRun(w.db, [w.track('One')!.release_id, w.track('Two')!.release_id]);
  let n = 0;
  const stopped = await runTakeover(w.db, w.deps, runId, { root: w.booth, shouldStop: () => n++ >= 1 });
  assert(stopped.state === 'stopped' && stopped.done === 1, `stopped after one, got ${JSON.stringify(stopped)}`);
  const left = resumableRun(w.db);
  assert(left?.runId === runId && left.pending === 1, `the stopped run can be carried on, got ${JSON.stringify(left)}`);
  const rest = await runTakeover(w.db, w.deps, runId, { root: w.booth });
  assert(rest.done === 1 && w.fileOf('Two')!.ownership === 'booth' && resumableRun(w.db) === null, `carrying on finishes it, got ${JSON.stringify(rest)}`);
  console.log('ok I4 carry on');

  w.add('Music/C/01 Three.mp3', 'AUD3', 'Three', 'relC');
  await w.sync();
  const notAFolder = w.p('a-file');
  writeFileSync(notAFolder, 'x');
  const id2 = createTakeoverRun(w.db, [w.track('Three')!.release_id]);
  const r = await runTakeover(w.db, w.deps, id2, { root: join(notAFolder, 'Booth') });
  assert(r.state === 'failed' && r.error, `a run that can't start fails, got ${JSON.stringify(r)}`);
  assert((w.db.prepare(`SELECT state FROM takeover_run WHERE id = ?`).get(id2) as { state: string }).state === 'failed', 'and says so, rather than staying running');
  // A stray file in the staging folder doesn't stop a run.
  mkdirSync(join(w.booth, '.booth-takeover'), { recursive: true });
  writeFileSync(join(w.booth, '.booth-takeover', '.DS_Store'), 'x');
  const r2 = await runTakeover(w.db, w.deps, id2, { root: w.booth });
  assert(r2.state === 'done' && r2.done === 1, `a stray staging file is harmless, got ${JSON.stringify(r2)}`);
  console.log('ok I5 a run that cannot start');
}

// --- I6: taking a copy out of the library ---------------------------------------------------------------
{
  const w = world();
  w.add('Music/A/01 One.mp3', 'AUD1', 'One', 'relA');
  w.add('Music/B/01 Same.mp3', 'AUD1', 'Same', 'relB');
  await w.sync();
  await w.takeOver('One');
  await w.sync();
  const dup = listOpenFindings(w.db).find((f) => f.kind === 'duplicate')!;
  assert(dup, 'scenario: the copy and the other file are duplicates');
  const copy = w.fileOf('One')!;
  const other = w.fileOf('Same')!;
  settleFinding(w.db, dup.id, { type: 'keep_one', fileId: other.id });
  for (let i = 0; i < 3; i++) await w.sync();
  assert(!w.track('One'), `the left-out track stays gone, got ${JSON.stringify(w.track('One'))}`);
  assert(w.track('Same') && !listOpenFindings(w.db).some((f) => f.kind === 'duplicate'), `and the pair doesn't come back, got ${JSON.stringify(listOpenFindings(w.db))}`);
  assert(copy, 'scenario holds');
  console.log('ok I6 an excluded copy still replaces its original');
}

// --- I7 + M3: undo stays inside Booth's folder ------------------------------------------------------------
{
  const w = world();
  w.add('Music/A/01 One.mp3', 'AUD1', 'One', 'relA');
  await w.sync();
  const rel = w.track('One')!.release_id;
  await w.takeOver('One');
  await runTakeover(w.db, w.deps, createTakeoverRun(w.db, [rel]), { root: w.booth }); // clears the empty staging folder
  writeFileSync(w.p('Parent/.DS_Store'), 'x');
  await undoRelease(w.db, w.deps, rel, { root: w.booth });
  assert(existsSync(w.booth), 'Booth’s folder itself stays');
  assert(existsSync(w.p('Parent/.DS_Store')), 'and nothing outside it is touched');
  console.log('ok I7 undo stops at Booth’s folder');

  // A copy row somehow outside Booth's folder is refused, not deleted.
  await w.takeOver('One');
  const c = w.fileOf('One')!;
  const elsewhere = w.p('Elsewhere/01 One.mp3');
  mkdirSync(dirname(elsewhere), { recursive: true });
  renameSync(c.path, elsewhere);
  w.db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`).run(elsewhere, c.id);
  let refused = '';
  try { await undoRelease(w.db, w.deps, rel, { root: w.booth }); } catch (e) { refused = (e as Error).message; }
  assert(refused && existsSync(elsewhere) && w.fileOf('One')!.id === c.id, `undo refuses a file outside Booth's folder, got "${refused}"`);
  console.log('ok M3 undo only deletes inside Booth’s folder');
}

// --- I8: undo when nothing lists the original any more -------------------------------------------------------
{
  const w = world();
  w.add('Music/A/01 One.mp3', 'AUD1', 'One', 'relA');
  await w.sync();
  w.star('One');
  await w.takeOver('One');
  w.listed.length = 0; // removed from Music.app, the file left on disk
  await w.sync();
  const copy = w.fileOf('One')!;
  assert(copy.ownership === 'booth' && w.track('One')?.starred_at, 'scenario: the copy keeps the track alive');
  let refused = '';
  try { await undoRelease(w.db, w.deps, w.track('One')!.release_id, { root: w.booth }); } catch (e) { refused = (e as Error).message; }
  assert(/list/i.test(refused) && existsSync(copy.path) && w.fileOf('One')!.id === copy.id, `undo refuses, got "${refused}"`);
  await w.sync();
  assert(w.track('One')?.starred_at, 'and the star survives');
  console.log('ok I8 undo refuses an unlisted original');
}

console.log('PASS verify-takeover-review');
