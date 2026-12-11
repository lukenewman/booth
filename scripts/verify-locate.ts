/**
 * Locating a missing file (BOO-262). Load-bearing claims:
 *  - the file row keeps its id, so the track, its star and playlist place stay;
 *  - an export still listing the old path is read as the new one, and the
 *    finding clears; a missing file left as is clears too;
 *  - a file whose audio differs is refused unless asked to use it anyway;
 *  - Booth's own copies, files in Booth's folder and files already in the
 *    library are refused;
 *  - a missing file left as is is listed apart and can still be forgotten;
 *  - the alias stops once a file is back at the old path.
 * Temp dirs and an in-memory database only.
 *
 * Run: bun verify scripts/verify-locate.ts
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import type { FileListDeps } from '../src/lib/server/library/fileList';
import type { FileTags } from '../src/lib/server/library/tags';
import { buildLocalResult, type Catalog } from '../src/lib/server/sources/local/localResult';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';
import { listLeftMissing, listOpenFindings, refreshFindings, settleFinding } from '../src/lib/server/library/findings';
import { addTrack, createPlaylist } from '../src/lib/server/library/playlists';
import { LocateError, locatedFrom, locateMissingFile } from '../src/lib/server/library/locate';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = mkdtempSync(join(tmpdir(), 'booth-locate-'));
const p = (name: string) => join(root, name);
function write(name: string, audio: string, title: string) {
  mkdirSync(dirname(p(name)), { recursive: true });
  writeFileSync(p(name), `${audio}\n${title}\n`);
}
const fingerprint = async (path: string) => createHash('md5').update(readFileSync(path, 'utf8').split('\n')[0]).digest('hex');
const deps: FileListDeps = {
  fingerprint,
  async readTags(path): Promise<FileTags> {
    const [, title] = readFileSync(path, 'utf8').split('\n');
    return { title, artist: 'Artist', album: 'Album', year: 2020, trackNumber: 1, booth: {} };
  },
};

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

const RELEASE = 'itunes-album:abc';
type Listed = { pid: string; name: string; pos: number; title: string };
function catalog(listed: Listed[]): Catalog {
  return {
    id: 'music',
    releases: [{ externalId: RELEASE, title: 'Album', artist: 'Artist', year: 2021 }],
    tracks: listed.map((t) => ({
      catalogId: t.pid,
      path: p(t.name),
      track: { title: t.title, artist: 'Artist', album: 'Album', position: String(t.pos), releaseExternalId: RELEASE, facets: {} },
    })),
  };
}
async function sync(listed: Listed[], folders: { root: string; files: string[] }[] = []) {
  const built = await buildLocalResult(db, {
    catalogs: [catalog(listed)], boothFiles: [], groupIdFor: releaseIdForTags,
    folders: folders.map((f) => ({ ...f, online: true })),
  }, deps);
  collate(db, 'local', { tracks: built.tracks, releases: built.releases });
  refreshFindings(db, null, built.fileIds);
  return built;
}
const fileRow = (id: string) => db.prepare(`SELECT path, present FROM audio_file WHERE id = ?`).get(id) as { path: string; present: number };
const trackOf = (fileId: string) => (db.prepare(`SELECT entity_id FROM source_link WHERE source = 'local' AND entity_kind = 'track' AND external_id = ?`).get(fileId) as { entity_id: string } | null)?.entity_id;
const missingOpen = () => listOpenFindings(db).filter((f) => f.kind === 'missing');
const boothRoot = p('Booth');
const opts = (path: string, anyway = false) => ({ path, anyway, fingerprint, boothRoots: [boothRoot] });
async function refused(findingId: string, path: string, code: 'refused' | 'different', what: string) {
  try { await locateMissingFile(db, findingId, opts(path)); } catch (e) {
    assert(e instanceof LocateError && e.code === code, `${what}: wrong refusal ${e}`);
    return;
  }
  fail(`${what}: not refused`);
}

const listed: Listed[] = [
  { pid: 'P1', name: 'A/01.mp3', pos: 1, title: 'One' },
  { pid: 'P2', name: 'A/02.mp3', pos: 2, title: 'Two' },
];
write('A/01.mp3', 'AUDIO-1', 'One');
write('A/02.mp3', 'AUDIO-2', 'Two');
await sync(listed);

// --- Locate a moved file; the export still lists the old path ---------------
{
  const fileId = (db.prepare(`SELECT id FROM audio_file WHERE path = ?`).get(p('A/02.mp3')) as { id: string }).id;
  const track = trackOf(fileId)!;
  db.prepare(`UPDATE track SET starred_at = '2026-01-01' WHERE id = ?`).run(track);
  const pl = createPlaylist(db, 'Set');
  addTrack(db, pl.id, track);

  mkdirSync(p('Moved'), { recursive: true });
  renameSync(p('A/02.mp3'), p('Moved/two.mp3'));
  await sync(listed);
  const [f] = missingOpen();
  assert(f && f.files[0].fileId === fileId && f.canLocate, `missing raised and locatable, got ${JSON.stringify(missingOpen())}`);

  // Wrong audio, Booth's folder, the old path itself, a file already in the library.
  write('Other/two.mp3', 'AUDIO-OTHER', 'Two');
  await refused(f.id, p('Other/two.mp3'), 'different', 'different audio');
  write('Booth/two.mp3', 'AUDIO-2', 'Two');
  await refused(f.id, p('Booth/two.mp3'), 'refused', 'inside Booth’s folder');
  await refused(f.id, p('A/01.mp3'), 'refused', 'already in the library');

  const r = await locateMissingFile(db, f.id, opts(p('Moved/two.mp3')));
  assert(r.musicId === 'P2', `Music.app's id comes back to point it, got ${r.musicId}`);
  await sync(listed); // the export still says A/02.mp3
  assert(fileRow(fileId).path.endsWith('/Moved/two.mp3') && fileRow(fileId).present === 1, `row follows, got ${JSON.stringify(fileRow(fileId))}`);
  assert(trackOf(fileId) === track, 'same track, same link');
  assert(db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(track), 'track still there');
  assert((db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(track) as { starred_at: string }).starred_at, 'star kept');
  assert(db.prepare(`SELECT 1 FROM playlist_track WHERE playlist_id = ? AND track_id = ?`).get(pl.id, track), 'playlist place kept');
  assert(missingOpen().length === 0, `finding cleared, got ${JSON.stringify(missingOpen())}`);
  const fp = db.prepare(`SELECT key_value FROM match_key WHERE entity_kind = 'track' AND key_type = 'file_path' AND entity_id = ?`).all(track) as { key_value: string }[];
  assert(fp.length && fp.every((k) => k.key_value.endsWith('/Moved/two.mp3')), `playback path follows, got ${JSON.stringify(fp)}`);
  assert(locatedFrom(db)(fileRow(fileId).path) === p('A/02.mp3').normalize('NFC'), 'date-added history still finds the old place');

  // The export catches up (Music.app re-pointed): nothing changes.
  const caughtUp = [listed[0], { ...listed[1], name: 'Moved/two.mp3' }];
  await sync(caughtUp);
  assert(trackOf(fileId) === track && fileRow(fileId).present === 1 && missingOpen().length === 0, 'export catching up changes nothing');
  console.log('ok locate a moved file');

  // A file back at the old path, listed there again: the listing means that
  // file, as with any move Music.app makes, not the located one.
  write('A/02.mp3', 'AUDIO-2B', 'Two again');
  await sync(listed);
  assert(fileRow(fileId).path === p('A/02.mp3') && fileRow(fileId).present === 1, `the track follows the listing back, got ${JSON.stringify(fileRow(fileId))}`);
  console.log('ok alias stops when the old path has a file');
}

// --- Left as is: listed apart, locatable, forgettable -----------------------
{
  const three: Listed[] = [{ pid: 'P3', name: 'C/03.mp3', pos: 3, title: 'Three' }, { pid: 'P4', name: 'C/04.mp3', pos: 4, title: 'Four' }];
  write('C/03.mp3', 'AUDIO-3', 'Three');
  write('C/04.mp3', 'AUDIO-4', 'Four');
  await sync(three);
  renameSync(p('C/03.mp3'), p('C3-moved.mp3'));
  renameSync(p('C/04.mp3'), p('C4-gone.mp3'));
  await sync(three);
  const open = missingOpen();
  assert(open.length === 2, `two missing, got ${open.length}`);
  for (const f of open) settleFinding(db, f.id, { type: 'leave' });
  await sync(three);
  assert(missingOpen().length === 0 && listLeftMissing(db).length === 2, `left ones listed apart, got ${listLeftMissing(db).length}`);
  assert(listLeftMissing(db).every((f) => f.left && f.canLocate), 'left ones are flagged and locatable');

  const three3 = listLeftMissing(db).find((f) => f.files[0].path.endsWith('03.mp3'))!;
  await locateMissingFile(db, three3.id, opts(p('C3-moved.mp3')));
  await sync(three);
  assert(listLeftMissing(db).length === 1 && missingOpen().length === 0, 'located one leaves the list, and stays fixed');

  const four = listLeftMissing(db)[0];
  const fid = four.files[0].fileId;
  const r = settleFinding(db, four.id, { type: 'forget' });
  assert(r.needsSync, 'forgetting a left one needs a sync');
  await sync(three);
  assert(!trackOf(fid) && listLeftMissing(db).length === 0, 'forgotten track is gone');
  console.log('ok left as is: listed, locatable, forgettable');
}

// --- Booth's own copy can't be located ---------------------------------------
{
  write('D/05.mp3', 'AUDIO-5', 'Five');
  const d: Listed[] = [{ pid: 'P5', name: 'D/05.mp3', pos: 5, title: 'Five' }];
  await sync(d);
  const id = (db.prepare(`SELECT id FROM audio_file WHERE path = ?`).get(p('D/05.mp3')) as { id: string }).id;
  db.prepare(`UPDATE audio_file SET ownership = 'booth', present = 0 WHERE id = ?`).run(id);
  db.prepare(`INSERT INTO finding (id, kind, subject_key, file_ids) VALUES ('fb', 'missing', ?, ?)`).run(id, JSON.stringify([id]));
  await refused('fb', p('C3-moved.mp3'), 'refused', 'Booth’s own copy');
  console.log('ok Booth’s copy refused');
}

console.log('all locate checks passed');
