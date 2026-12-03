/**
 * Loose tracks are releases of their own (BOO-188): a file with no album tag
 * joins the library as a one-track release named after the track, so it shows
 * under Releases, takes genres and can be managed. Load-bearing claims:
 *  - an album still groups its tracks into one release;
 *  - each loose track gets its own release, titled and credited like the track;
 *  - a file with no tags is titled by its file name without the extension, and
 *    two such files with the same name in different folders stay apart;
 *  - the same loose track synced again keeps the same release;
 *  - taking a loose track over writes no album into the copy, files it at
 *    <artist>/<title>, and the next sync keeps it in the same release.
 * Runs the real sync + collate against a throwaway DB and temp folders; every
 * path the sync reads or writes is pointed into the temp dir first, so it
 * never touches ~/.booth or the real export. Needs ffmpeg.
 *
 * Run: bun verify scripts/verify-loose-releases.ts
 */
import { mkdirSync, mkdtempSync, rmSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'booth-loose-'));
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
const { createTakeoverRun, factsForTrack, runTakeover } = await import('../src/lib/server/takeover/engine');
const { writeTags } = await import('../src/lib/server/library/tag_writer');
const { readTags } = await import('../src/lib/server/library/tags');
const { audioFingerprint } = await import('../src/lib/server/library/fingerprint');

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `\n    ${detail}`}`);
}

let freq = 100;
function makeMp3(path: string, meta: Record<string, string>) {
  const r = Bun.spawnSync([
    'ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=${(freq += 50)}:duration=1`,
    ...Object.entries(meta).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]),
    path,
  ]);
  if (r.exitCode !== 0) throw new Error(`ffmpeg failed: ${r.stderr.toString()}`);
}

try {
  const folder = join(tmp, 'usb-dump');
  mkdirSync(join(folder, 'a'), { recursive: true });
  mkdirSync(join(folder, 'b'), { recursive: true });
  makeMp3(join(folder, 'one.mp3'), { title: 'First Tune', artist: 'Folder Artist', album: 'Old USB', date: '2019', track: '1' });
  makeMp3(join(folder, 'two.mp3'), { title: 'Second Tune', artist: 'Folder Artist', album: 'Old USB', date: '2019', track: '2' });
  makeMp3(join(folder, 'loose1.mp3'), { title: 'Loose Tune', artist: 'Someone' });
  makeMp3(join(folder, 'loose2.mp3'), { title: 'Other Loose', artist: 'Someone Else', date: '2021' });
  // ffmpeg writes an encoder tag but no title, artist or album.
  makeMp3(join(folder, 'a', 'track07.mp3'), {});
  makeMp3(join(folder, 'b', 'track07.mp3'), {});

  const db = getDb();
  addFolderSource(db, folder);
  collate(db, 'local', await syncITunesLibrary());

  const rows = db.prepare(
    `SELECT t.title, ta.name AS artist, r.id AS releaseId, r.title AS releaseTitle, ra.name AS releaseArtist, r.year
       FROM track t JOIN artist ta ON ta.id = t.artist_id
       LEFT JOIN release r ON r.id = t.release_id LEFT JOIN artist ra ON ra.id = r.artist_id
      ORDER BY t.title`,
  ).all() as { title: string; artist: string; releaseId: string | null; releaseTitle: string | null; releaseArtist: string | null; year: number | null }[];
  const by = (title: string) => rows.filter((r) => r.title === title);

  check('every track has a release', rows.length === 6 && rows.every((r) => r.releaseId), JSON.stringify(rows));
  const album = [...by('First Tune'), ...by('Second Tune')];
  check('an album still groups into one release', album.length === 2 && album[0].releaseId === album[1].releaseId && album[0].releaseTitle === 'Old USB');
  const loose = by('Loose Tune')[0];
  check('a loose track is a release named and credited like the track', loose?.releaseTitle === 'Loose Tune' && loose.releaseArtist === 'Someone', JSON.stringify(loose));
  const loose2 = by('Other Loose')[0];
  check('a loose track keeps its year on its release', loose2?.releaseTitle === 'Other Loose' && loose2.year === 2021, JSON.stringify(loose2));
  const tagless = by('track07');
  check('a file with no tags is titled by its name without the extension', tagless.length === 2 && tagless.every((t) => t.releaseTitle === 'track07'), JSON.stringify(rows.map((r) => r.title)));
  check('two tagless files of the same name stay apart', tagless.length === 2 && tagless[0].releaseId !== tagless[1].releaseId);
  const releases = (db.prepare(`SELECT COUNT(*) AS n FROM release`).get() as { n: number }).n;
  check('Releases holds the album and four loose tracks', releases === 5, `releases: ${releases}`);

  const before = new Map(rows.map((r) => [r.title + r.releaseId, r.releaseId]));
  collate(db, 'local', await syncITunesLibrary());
  const after = db.prepare(`SELECT t.title, t.release_id AS releaseId FROM track t`).all() as { title: string; releaseId: string }[];
  check('a second sync keeps every release', after.length === 6 && after.every((r) => before.has(r.title + r.releaseId)));

  const looseId = (db.prepare(`SELECT id FROM track WHERE title = 'Loose Tune'`).get() as { id: string }).id;
  const facts = factsForTrack(db, looseId);
  check('taking a loose track over writes no album', facts.names?.album === undefined && !!facts.releaseKey?.startsWith('itunes-single:'), JSON.stringify(facts.names));
  const albumId = (db.prepare(`SELECT id FROM track WHERE title = 'First Tune'`).get() as { id: string }).id;
  check('taking an album track over still writes its album', factsForTrack(db, albumId).names?.album === 'Old USB');

  const looseRelease = (db.prepare(`SELECT release_id AS r FROM track WHERE id = ?`).get(looseId) as { r: string }).r;
  const root = process.env.BOOTH_LIBRARY_PATH!;
  mkdirSync(root, { recursive: true });
  const deps = { writeTags, readTags, fingerprint: audioFingerprint, freeBytes: (d: string) => { const st = statfsSync(d); return Number(st.bavail) * Number(st.bsize); } };
  const run = await runTakeover(db, deps, createTakeoverRun(db, [looseRelease]), { root });
  check('a loose track\'s release can be taken over', run.done === 1 && run.failed === 0, JSON.stringify(run));
  collate(db, 'local', await syncITunesLibrary());
  const managed = db.prepare(
    `SELECT t.release_id AS r, f.path, f.ownership, f.tags FROM track t
       JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
       JOIN audio_file f ON f.id = sl.external_id WHERE t.id = ?`,
  ).get(looseId) as { r: string; path: string; ownership: string; tags: string };
  check('the copy sits at <artist>/<title> with no album tag', managed.ownership === 'booth' && managed.path === join(root, 'Someone', 'Loose Tune.mp3') && !JSON.parse(managed.tags).album, JSON.stringify({ ...managed, tags: undefined }));
  check('after a sync it is still in the same release', managed.r === looseRelease);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
