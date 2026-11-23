/**
 * Import Luke's Music.app playlists into a SCRATCH copy of the library, with a
 * fake playlist log, and print what came in. Reads the export read-only;
 * never opens ~/.booth/booth.db for writing.
 *
 *   sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"
 *   bun scripts/probe-playlist-import.ts <scratch>/booth.db
 */
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { importPlaylists, musicTrackFor } from '../src/lib/server/library/playlistImport';
import { getPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import { folderPath } from '../src/lib/server/library/playlistFolders';
import { readMusicPlaylists } from '../src/lib/server/sources/local/musicPlaylists';

const scratch = process.argv[2];
if (!scratch || scratch.includes('/.booth/')) { console.error('pass a scratch copy, not the real library'); process.exit(1); }
const db = new Database(scratch);
runMigrations(db);
const items = readMusicPlaylists(readFileSync(join(homedir(), 'Music/Music/Library.xml'), 'utf8'));
const pick = items.filter((i) => i.kind === 'plain').map((i) => i.sourceId);
const log: unknown[] = [];
const deps = {
  localOrigin: 'desktop',
  journal: { annotation: () => {}, styleColor: () => {}, playlist: (_db: unknown, id: string, body: unknown) => { log.push({ id, body }); } },
  ownedWrites: { tracks: () => {}, release: () => {} },
  requestDiscogsSync: () => {},
};
const before = new Set(listPlaylists(db).map((p) => p.id));
const s = importPlaylists(db, deps as never, 'music', items, pick, musicTrackFor(db));
console.log('summary', s);
for (const p of listPlaylists(db).filter((p) => !before.has(p.id))) {
  const d = getPlaylist(db, p.id)!;
  const missing = d.sections.flatMap((x) => x.entries).filter((e) => !e.track).length;
  console.log(`${[...folderPath(db, p.folderId), p.name].join(' › ')}: ${p.trackCount} tracks, ${missing} missing`);
}
console.log(`log events: ${log.length} (fake; nothing written to the real playlist log)`);
