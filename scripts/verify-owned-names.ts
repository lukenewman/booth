/**
 * Managed copies are named by their own tags (migration step 6b). Load-bearing claims:
 *  - a copy whose tags carry Booth's names shows those names, not Music.app's;
 *  - renaming the album in the copies' tags renames the same release (same id,
 *    star, vetted and crate row kept), because the release key in the tags
 *    holds its identity;
 *  - a copy with no Booth tags (a WAV copied as it was) keeps Music.app's names;
 *  - the release keeps Music.app's cover.
 * Temp dirs and an in-memory database only.
 *
 * Run: bun verify scripts/verify-owned-names.ts
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ulid } from 'ulid';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import type { FileListDeps } from '../src/lib/server/library/fileList';
import type { FileTags } from '../src/lib/server/library/tags';
import { addRelease, createPlaylist } from '../src/lib/server/library/playlists';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = mkdtempSync(join(tmpdir(), 'booth-owned-names-'));
const p = (n: string) => join(root, n);
/** A fake audio file: line 1 the audio, line 2 its tags as JSON. */
const write = (n: string, audio: string, tags: Partial<FileTags>) => {
  mkdirSync(dirname(p(n)), { recursive: true });
  writeFileSync(p(n), `${audio}\n${JSON.stringify({ booth: {}, ...tags })}\n`);
};
const deps: FileListDeps = {
  async fingerprint(path) { return createHash('md5').update(readFileSync(path, 'utf8').split('\n')[0]).digest('hex'); },
  async readTags(path) { return JSON.parse(readFileSync(path, 'utf8').split('\n')[1]) as FileTags; },
};

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

const REL = 'itunes-album:rel';
const booth = p('Booth');
write('Music/A/01.mp3', 'AUD1', { title: 'One', artist: 'Artist', album: 'Album', trackNumber: 1 });
write('Music/A/02.wav', 'AUD2', {});
const listed = [
  { pid: 'P1', path: p('Music/A/01.mp3'), pos: 1, title: 'One' },
  { pid: 'P2', path: p('Music/A/02.wav'), pos: 2, title: 'Two' },
];

async function sync() {
  const boothFiles = (db.prepare(`SELECT path FROM audio_file WHERE ownership = 'booth'`).all() as { path: string }[]).map((r) => r.path);
  const built = await buildLocalResult(db, {
    catalogs: [{
      id: 'music',
      releases: [{ externalId: REL, title: 'Album', artist: 'Artist', year: 2021, thumbUrl: '/api/artwork/x.jpg', coverUrl: '/api/artwork/x-full.jpg' }],
      tracks: listed.map((t) => ({ catalogId: t.pid, path: t.path, track: { title: t.title, artist: 'Artist', album: 'Album', position: String(t.pos), releaseExternalId: REL, facets: { playCount: 7 } } })),
    }],
    boothFiles,
    boothRoot: booth,
    groupIdFor: releaseIdForTags,
  }, deps);
  return collate(db, 'local', { tracks: built.tracks, releases: built.releases });
}
const fileOf = (path: string) => db.prepare(`SELECT id FROM audio_file WHERE path = ?`).get(path) as { id: string };
const releaseRow = () => db.prepare(`SELECT id, title, thumb_url, vetted_at FROM release`).all() as { id: string; title: string; thumb_url: string | null; vetted_at: string | null }[];
const track = (title: string) => db.prepare(`SELECT id, title, starred_at, release_id FROM track WHERE title = ?`).get(title) as { id: string; title: string; starred_at: string | null; release_id: string } | null;

// Read in place, then "taken over": each original gets a copy in Booth's folder,
// and the tracks point at the copies (as the takeover's flip does).
await sync();
const relId = releaseRow()[0].id;
const copies: [string, string, Partial<FileTags>][] = [
  ['Music/A/01.mp3', 'Booth/Artist/Album/01 One.mp3', { title: 'One', artist: 'Artist', album: 'Album', albumArtist: 'Artist', year: 2021, trackNumber: 1, booth: { RELEASE_KEY: REL, DATE_ADDED: '2020-01-01' } }],
  ['Music/A/02.wav', 'Booth/Artist/Album/02 Two.wav', {}],
];
for (const [orig, copy, tags] of copies) {
  write(copy, readFileSync(p(orig), 'utf8').split('\n')[0], tags);
  const o = fileOf(p(orig));
  const id = ulid();
  db.prepare(`INSERT INTO audio_file (id, path, ownership, copy_of, fingerprint, tags, present) VALUES (?, ?, 'booth', ?, (SELECT fingerprint FROM audio_file WHERE id = ?), ?, 1)`)
    .run(id, p(copy), o.id, o.id, JSON.stringify({ booth: {}, ...tags }));
  db.prepare(`UPDATE source_link SET external_id = ? WHERE source = 'local' AND entity_kind = 'track' AND external_id = ?`).run(id, o.id);
}
await sync();
db.prepare(`UPDATE track SET starred_at = '2026-01-01' WHERE id = ?`).run(track('One')!.id);
db.prepare(`UPDATE release SET vetted_at = '2026-01-02' WHERE id = ?`).run(relId);
const gig = createPlaylist(db, 'Gig', 60);
addRelease(db, gig.id, relId);

// --- 1. renamed in the copy's tags: the same release, renamed --------------------------
{
  write('Booth/Artist/Album/01 One.mp3', 'AUD1', { title: 'One (Edit)', artist: 'Artist', album: 'Album (Remastered)', albumArtist: 'Artist', year: 2021, trackNumber: 1, booth: { RELEASE_KEY: REL, DATE_ADDED: '2020-01-01' } });
  const c = await sync();
  const rels = releaseRow().filter((r) => db.prepare(`SELECT 1 FROM track WHERE release_id = ?`).get(r.id));
  assert(rels.length === 1 && rels[0].id === relId, `still one release, the same one, got ${JSON.stringify(releaseRow())}`);
  assert(rels[0].title === 'Album (Remastered)', `the release takes the copy's album, got ${rels[0].title}`);
  const one = track('One (Edit)');
  assert(one && one.release_id === relId, `the track takes the copy's title and stays on its release, got ${JSON.stringify(one)}`);
  assert(one.starred_at === '2026-01-01', 'its star is kept');
  assert(rels[0].vetted_at === '2026-01-02', 'vetted is kept');
  assert(db.prepare(`SELECT 1 FROM playlist_release WHERE playlist_id = ? AND release_id = ?`).get(gig.id, relId), 'the crate row is kept');
  assert(c.tracksDeleted === 0, `nothing deleted, got ${c.tracksDeleted}`);
  console.log('ok names from the copy');
}

// --- 2. a second sync changes nothing --------------------------------------------------
{
  const before = JSON.stringify([releaseRow(), track('One (Edit)')]);
  const c = await sync();
  assert(c.tracksDeleted === 0 && JSON.stringify([releaseRow(), track('One (Edit)')]) === before, 'a second sync changes nothing');
  console.log('ok stable');
}

// --- 3. a copy with no Booth tags keeps Music.app's names ------------------------------
{
  const two = track('Two');
  assert(two && two.release_id === relId, `the WAV copy keeps Music.app's title and release, got ${JSON.stringify(two)}`);
  console.log('ok untagged copy');
}

// --- 4. the release keeps Music.app's cover --------------------------------------------
{
  assert(releaseRow().find((r) => r.id === relId)?.thumb_url === '/api/artwork/x.jpg', `cover kept, got ${JSON.stringify(releaseRow())}`);
  console.log('ok cover');
}

console.log('PASS verify-owned-names');
