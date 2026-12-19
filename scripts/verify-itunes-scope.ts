/**
 * Only some playlists' tracks from iTunes (BOO-324). Load-bearing claims:
 *  - with the whole library chosen, every track comes in (as before);
 *  - with some playlists chosen, only their tracks come in; a folder stands
 *    for every playlist under it, including ones added to it later;
 *  - a song added to a chosen playlist later comes in on the next sync;
 *  - a track that leaves the chosen playlists stays, with its star;
 *  - switching to the whole library brings the rest in; switching back
 *    removes nothing;
 *  - a playlist entry whose file is in the Trash counts its good copy;
 *  - narrowing with a Trash entry already in Booth keeps its stars, on the
 *    good copy, even when no chosen playlist lists either;
 *  - importing another playlist later brings its tracks in too.
 * Real sync against a throwaway database and made-up files in a temp folder.
 * Needs ffmpeg.
 *
 * Run: bun verify scripts/verify-itunes-scope.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'booth-itunes-scope-'));
process.env.BOOTH_DB_PATH = join(tmp, 'data', 'test.db');
process.env.BOOTH_LIBRARY_PATH = join(tmp, 'Booth');
process.env.BOOTH_INBOX_PATH = join(tmp, 'Inbox');
process.env.BOOTH_ARTWORK_PATH = join(tmp, 'artwork');
process.env.BOOTH_KEPT_ORIGINALS_PATH = join(tmp, 'kept');
process.env.BOOTH_SETTINGS_PATH = join(tmp, 'settings.env');
process.env.BOOTH_MUSIC_HELPER = join(tmp, 'no-helper');
process.env.ITUNES_XML_PATH = join(tmp, 'Library.xml');
delete process.env.REKORDBOX_XML_PATH;
delete process.env.BANDCAMP_USERNAME;
delete process.env.ITUNES_SCOPE;
delete process.env.ITUNES_SCOPE_PLAYLISTS;
mkdirSync(join(tmp, 'data'));

const { getDb } = await import('../src/lib/server/db');
const { collate } = await import('../src/lib/server/library/collate');
const { readScope, saveScope, scopeKeys } = await import('../src/lib/server/sources/local/itunes_scope');
const { syncITunesLibrary } = await import('../src/lib/server/sources/local/sync');

let failures = 0;
function check(label: string, ok: unknown, detail: unknown = '') {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || detail === '' ? '' : `\n    ${JSON.stringify(detail)}`}`);
}

const hex = (pid: string) => Buffer.from(pid).toString('hex').toUpperCase().padStart(16, '0');
const url = (rel: string) => 'file://' + encodeURI(join(tmp, rel));
interface Entry { pid: string; name: string; at: string }
interface List { id: string; name: string; pids?: string[]; folder?: boolean; parent?: string }
function write(entries: Entry[], lists: List[]) {
  const idOf = new Map(entries.map((e, i) => [e.pid, i + 1]));
  const tracks = entries.map((e, i) => `<key>${i + 1}</key><dict><key>Track ID</key><integer>${i + 1}</integer>
<key>Persistent ID</key><string>${hex(e.pid)}</string><key>Name</key><string>${e.name}</string><key>Artist</key><string>Made Up</string>
<key>Album</key><string>${e.name} LP</string><key>Size</key><integer>5000</integer><key>Total Time</key><integer>200000</integer>
<key>Location</key><string>${url(e.at)}</string></dict>`).join('\n');
  const playlists = lists.map((l) => `<dict><key>Name</key><string>${l.name}</string><key>Playlist Persistent ID</key><string>${l.id}</string>
${l.folder ? '<key>Folder</key><true/>' : ''}${l.parent ? `<key>Parent Persistent ID</key><string>${l.parent}</string>` : ''}
${l.pids ? `<key>Playlist Items</key><array>${l.pids.map((p) => `<dict><key>Track ID</key><integer>${idOf.get(p)}</integer></dict>`).join('')}</array>` : ''}</dict>`).join('');
  writeFileSync(join(tmp, 'Library.xml'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Tracks</key><dict>${tracks}</dict><key>Playlists</key><array>${playlists}</array></dict></plist>`);
}

let freq = 200;
function audio(rel: string) {
  const path = join(tmp, rel);
  mkdirSync(dirname(path), { recursive: true });
  const r = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${(freq += 50)}:duration=1`, path]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

try {
  // A playlist entry in the Trash counts its good copy.
  const keys = scopeKeys([{ sourceId: 'P', name: 'p', parentId: null, kind: 'plain', entries: [{ key: 'T', artist: '', title: '', album: null, sameSong: ['G'] }] }], ['P']);
  check('a Trash entry in a chosen playlist counts its good copy', keys.has('T') && keys.has('G'));

  const db = getDb();
  const sync = async () => collate(db, 'local', await syncITunesLibrary());
  const titles = () => (db.prepare(`SELECT title FROM track ORDER BY title`).all() as { title: string }[]).map((r) => r.title).join(',');

  for (const n of ['a', 'b', 'c', 'd', 'e']) audio(`Music/${n}.mp3`);
  const all: Entry[] = [
    { pid: 'A', name: 'Alpha', at: 'Music/a.mp3' },
    { pid: 'B', name: 'Bravo', at: 'Music/b.mp3' },
    { pid: 'C', name: 'Charlie', at: 'Music/c.mp3' },
    { pid: 'D', name: 'Delta', at: 'Music/d.mp3' },
    { pid: 'E', name: 'Echo', at: 'Music/e.mp3' },
  ];
  const folder: List = { id: 'F0', name: 'gigs', folder: true };

  // Some playlists: P1 alone, and a folder holding P2.
  saveScope({ kind: 'playlists', ids: ['P1', 'F0'] });
  write(all, [{ id: 'P1', name: 'warmup', pids: ['A'] }, folder, { id: 'P2', name: 'peak', pids: ['B'], parent: 'F0' }]);
  await sync();
  check('only the chosen playlists’ tracks come in, a folder’s included', titles() === 'Alpha,Bravo', titles());

  // Nothing chosen yet (the moment between reading the library and picking): nothing comes in.
  saveScope({ kind: 'playlists', ids: [] });
  await sync();
  check('with none picked yet, nothing new comes in and nothing leaves', titles() === 'Alpha,Bravo', titles());
  saveScope({ kind: 'playlists', ids: ['P1', 'F0'] });

  // Star Alpha, then take it out of its playlist; add Charlie to the folder's playlist, and a new playlist to the folder.
  db.prepare(`UPDATE track SET starred_at = '2026-01-01' WHERE title = 'Alpha'`).run();
  write(all, [{ id: 'P1', name: 'warmup', pids: [] }, folder, { id: 'P2', name: 'peak', pids: ['B', 'C'], parent: 'F0' }, { id: 'P3', name: 'later', pids: ['D'], parent: 'F0' }]);
  await sync();
  check('songs added to chosen playlists, or to a new playlist in a chosen folder, come in', titles() === 'Alpha,Bravo,Charlie,Delta', titles());
  const alpha = db.prepare(`SELECT starred_at FROM track WHERE title = 'Alpha'`).get() as { starred_at: string | null } | null;
  check('a track that left the chosen playlists stays, with its star', !!alpha?.starred_at, alpha);

  saveScope({ kind: 'library' });
  await sync();
  check('switching to the whole library brings the rest in', titles() === 'Alpha,Bravo,Charlie,Delta,Echo', titles());

  saveScope({ kind: 'playlists', ids: ['P1'] });
  await sync();
  check('switching back to some playlists removes nothing', titles() === 'Alpha,Bravo,Charlie,Delta,Echo', titles());

  // Bravo's file goes to the Trash and iTunes lists a good copy under a new id, in no chosen playlist.
  db.prepare(`UPDATE track SET starred_at = '2026-01-01' WHERE title = 'Bravo'`).run();
  audio('Music/b2.mp3');
  const moved = all.map((e) => (e.pid === 'B' ? { ...e, at: '.Trash/b.mp3' } : e));
  write([...moved, { pid: 'B2', name: 'Bravo', at: 'Music/b2.mp3' }], [{ id: 'P1', name: 'warmup', pids: [] }]);
  await sync();
  const bravos = db.prepare(`SELECT starred_at FROM track WHERE title = 'Bravo'`).all() as { starred_at: string | null }[];
  check('a song moved to the Trash hands its star to the good copy, out of the playlists or not', bravos.length === 1 && !!bravos[0].starred_at, bravos);

  // Deleted from iTunes still leaves, as before.
  write([...moved.filter((e) => e.pid !== 'E'), { pid: 'B2', name: 'Bravo', at: 'Music/b2.mp3' }], [{ id: 'P1', name: 'warmup', pids: [] }]);
  await sync();
  check('a track deleted from iTunes still leaves Booth', titles() === 'Alpha,Bravo,Charlie,Delta', titles());

  // Importing another playlist later (Settings) adds it to the chosen ones, so its tracks aren't missing.
  const foxtrot: Entry = { pid: 'G', name: 'Foxtrot', at: 'Music/f.mp3' };
  audio('Music/f.mp3');
  write([...all, foxtrot], [{ id: 'P1', name: 'warmup', pids: [] }, { id: 'P9', name: 'extra', pids: ['G'] }]);
  await sync();
  check('scenario: a song in no chosen playlist stays out', !titles().includes('Foxtrot'), titles());
  const { POST } = await import('../src/routes/api/playlists/import/music/+server');
  const res = await POST({ request: new Request('http://x/', { method: 'POST', body: JSON.stringify({ pick: ['P9'] }) }) } as never) as Response;
  const summary = await res.json();
  check('importing another playlist brings its tracks in with it', summary.tracks === 1 && summary.missing === 0 && titles().includes('Foxtrot'), { summary, titles: titles() });
  const now = readScope();
  check('and it counts among the chosen ones from then on', now.kind === 'playlists' && now.ids.join() === 'P1,P9', now);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) {
  console.error(`FAIL verify-itunes-scope (${failures})`);
  process.exit(1);
}
console.log('PASS verify-itunes-scope');
