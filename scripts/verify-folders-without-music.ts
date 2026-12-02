/**
 * Folders without Music.app (BOO-173): someone whose music is only folders
 * syncs without ever setting an Apple Music library. Load-bearing claims:
 *  - with no library set and a folder source added, the local sync runs and
 *    the folder's files become tracks from their own tags;
 *  - a library that WAS set and is now gone stops the sync with a clear
 *    error instead of pruning every track it brought in.
 * Runs the real sync + collate against a throwaway DB and temp folders; every
 * path the sync reads or writes is pointed into the temp dir first, so it
 * never touches ~/.booth or the real export. Needs ffmpeg.
 *
 * Run: bun verify scripts/verify-folders-without-music.ts
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'booth-folders-only-'));
process.env.BOOTH_DB_PATH = join(tmp, 'test.db');
process.env.BOOTH_LIBRARY_PATH = join(tmp, 'Booth');
process.env.BOOTH_INBOX_PATH = join(tmp, 'Inbox');
process.env.BOOTH_ARTWORK_PATH = join(tmp, 'artwork');
process.env.BOOTH_KEPT_ORIGINALS_PATH = join(tmp, 'kept');
process.env.BOOTH_SETTINGS_PATH = join(tmp, 'settings.env');
delete process.env.ITUNES_XML_PATH;
delete process.env.REKORDBOX_XML_PATH;
delete process.env.BANDCAMP_USERNAME;

const { getDb } = await import('../src/lib/server/db');
const { collate } = await import('../src/lib/server/library/collate');
const { addFolderSource } = await import('../src/lib/server/library/folders');
const { syncITunesLibrary } = await import('../src/lib/server/sources/local/sync');

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `\n    ${detail}`}`);
}

function makeMp3(path: string, title: string, freq: number) {
  const r = Bun.spawnSync([
    'ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=1`,
    '-metadata', `title=${title}`, '-metadata', 'artist=Folder Artist',
    '-metadata', 'album=Old USB', '-metadata', 'date=2019', '-metadata', `track=${freq / 100}`,
    path,
  ]);
  if (r.exitCode !== 0) throw new Error(`ffmpeg failed: ${r.stderr.toString()}`);
}

try {
  const folder = join(tmp, 'usb-dump');
  mkdirSync(folder, { recursive: true });
  makeMp3(join(folder, 'one.mp3'), 'First Tune', 100);
  makeMp3(join(folder, 'two.mp3'), 'Second Tune', 200);

  const db = getDb();
  addFolderSource(db, folder);

  let result;
  try {
    result = await syncITunesLibrary();
  } catch (e) {
    check('syncs with no Apple Music library set', false, String(e));
  }
  if (result) {
    check('syncs with no Apple Music library set', true);
    check('reports no Music.app input', result.input === undefined);
    const titles = result.tracks.map((t) => t.title).sort();
    check('folder files become tracks from their tags', JSON.stringify(titles) === JSON.stringify(['First Tune', 'Second Tune']), `got ${JSON.stringify(titles)}`);
    check('folder is reported online with both files', result.folders?.[0]?.online === true && result.folders?.[0]?.files === 2, JSON.stringify(result.folders));
    collate(db, 'local', result);
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM track`).get() as { n: number }).n;
    check('collate stores the tracks', n === 2, `track rows: ${n}`);
  }

  // A library that brought tracks in and is no longer set: refuse, don't prune.
  db.prepare(
    `INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at, names)
     SELECT 'music', 'PID1', id, path, datetime('now'), '{}' FROM audio_file LIMIT 1`,
  ).run();
  let refused = '';
  try {
    await syncITunesLibrary();
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  check('a lost library setting stops the sync instead of pruning', /no longer set/.test(refused), refused || 'sync ran');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
