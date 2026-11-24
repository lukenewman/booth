/**
 * rekordbox playlists from its collection export. Load-bearing claims:
 *  - the ROOT folder isn't shown; folders and playlists nest as in rekordbox;
 *  - identity is the folder path plus name, with #2 for a second sibling of the same name,
 *    and a folder and a playlist of the same name stay distinct;
 *  - TrackID entries keep their order and carry the file path and names; an entry for a
 *    track not in the collection is kept, named by nothing it can't know;
 *  - location (KeyType 1) entries work;
 *  - a cut-off export is refused.
 * Run: bun verify scripts/verify-rekordbox-playlists.ts
 */
import { readRekordboxPlaylists } from '../src/lib/server/library/rekordboxPlaylists';
import { IncompleteExportError } from '../src/lib/server/cdj/rekordbox-xml';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const loc = (p: string) => `file://localhost${encodeURI(p)}`;
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><PRODUCT Name="rekordbox"/>
<COLLECTION Entries="3">
<TRACK TrackID="1" Name="One" Artist="Ann" Album="LP" Location="${loc('/m/Ann/01 One.mp3')}"/>
<TRACK TrackID="2" Name="Two &amp; Co" Artist="Bob" Location="${loc('/m/Bob/Café.mp3')}"><TEMPO Inizio="0.1" Bpm="122" Metro="4/4" Battito="1"/></TRACK>
<TRACK TrackID="3" Name="Three" Artist="Cy" Location="${loc('/m/Cy/3.mp3')}"/>
</COLLECTION>
<PLAYLISTS>
<NODE Type="0" Name="ROOT" Count="4">
<NODE Type="0" Name="Gigs" Count="2">
<NODE Name="Sat" Type="1" KeyType="0" Entries="3"><TRACK Key="2"/><TRACK Key="1"/><TRACK Key="9"/></NODE>
<NODE Name="Sat" Type="1" KeyType="0" Entries="1"><TRACK Key="3"/></NODE>
</NODE>
<NODE Name="By path" Type="1" KeyType="1" Entries="1"><TRACK Key="${loc('/m/Cy/3.mp3')}"/></NODE>
<NODE Type="0" Name="Sat" Count="0"></NODE>
<NODE Name="Sat" Type="1" KeyType="0" Entries="0"/>
</NODE>
</PLAYLISTS>
</DJ_PLAYLISTS>`;

const lists = readRekordboxPlaylists(xml);
const names = lists.map((l) => `${l.kind}:${l.sourceId}`);
assert(!lists.some((l) => l.name === 'ROOT'), 'ROOT isn\'t shown');
const gigs = lists.find((l) => l.kind === 'folder' && l.name === 'Gigs')!;
assert(gigs && gigs.parentId === null, 'a top-level folder has no parent');
const sats = lists.filter((l) => l.kind === 'plain' && l.name === 'Sat');
assert(sats.length === 3 && new Set(sats.map((s) => s.sourceId)).size === 3, `three distinct "Sat" playlists, got ${JSON.stringify(names)}`);
const satInGigs = sats.filter((s) => s.parentId === gigs.sourceId);
assert(satInGigs.length === 2 && satInGigs[1].sourceId.endsWith('\u241F#2'), `the second sibling of a name gets #2, got ${satInGigs.map((s) => s.sourceId)}`);
const satFolder = lists.find((l) => l.kind === 'folder' && l.name === 'Sat')!;
assert(satFolder && satFolder.sourceId !== sats.find((s) => s.parentId === null)!.sourceId, 'a folder and a playlist of the same name are distinct');
assert(JSON.stringify(readRekordboxPlaylists(xml).map((l) => l.sourceId)) === JSON.stringify(lists.map((l) => l.sourceId)), 'identities are stable across reads');
// Children of two same-named folders, and a name that looks like a suffix, still get distinct ids (review).
{
  const twin = `<?xml version="1.0"?><DJ_PLAYLISTS><COLLECTION Entries="0"></COLLECTION><PLAYLISTS><NODE Type="0" Name="ROOT" Count="5">
<NODE Type="0" Name="Gigs" Count="1"><NODE Name="Sat" Type="1" KeyType="0" Entries="0"/></NODE>
<NODE Type="0" Name="Gigs" Count="1"><NODE Name="Sat" Type="1" KeyType="0" Entries="0"/></NODE>
<NODE Name="Mix" Type="1" KeyType="0" Entries="0"/><NODE Name="Mix" Type="1" KeyType="0" Entries="0"/><NODE Name="Mix#2" Type="1" KeyType="0" Entries="0"/>
</NODE></PLAYLISTS></DJ_PLAYLISTS>`;
  const t = readRekordboxPlaylists(twin);
  const ids = t.map((x) => x.sourceId);
  assert(new Set(ids).size === ids.length, `every id distinct, got ${JSON.stringify(ids)}`);
  const sats = t.filter((x) => x.name === 'Sat');
  assert(sats[0].parentId !== sats[1].parentId, 'each Sat sits in its own Gigs');
  assert(JSON.stringify(readRekordboxPlaylists(twin).map((x) => x.sourceId)) === JSON.stringify(ids), 'and stable');
}
console.log('ok tree and identity');

const first = satInGigs[0];
assert(JSON.stringify(first.entries.map((e) => e.key)) === JSON.stringify(['/m/Bob/Café.mp3', '/m/Ann/01 One.mp3', '']), `order and paths, got ${JSON.stringify(first.entries.map((e) => e.key))}`);
assert(first.entries[0].title === 'Two & Co' && first.entries[0].artist === 'Bob' && first.entries[1].album === 'LP', 'names from the collection, unescaped');
assert(first.entries[2].title === 'Unknown track' && first.entries[2].artist === '', 'an entry for a track not in the collection is kept');
const byPath = lists.find((l) => l.name === 'By path')!;
assert(byPath.entries.length === 1 && byPath.entries[0].key === '/m/Cy/3.mp3' && byPath.entries[0].title === 'Three', 'location entries resolve through the collection');
console.log('ok entries');

let err: unknown;
try { readRekordboxPlaylists(xml.slice(0, xml.indexOf('</PLAYLISTS>'))); } catch (e) { err = e; }
assert(err instanceof IncompleteExportError, `a cut-off export is refused, got ${err}`);
console.log('ok cut off');

// --- matching by location: files read in place, managed copies' originals, handed-over old paths; never a dead link ---
{
  const { Database } = await import('bun:sqlite');
  const { runMigrations } = await import('../src/lib/server/db/migrate');
  const { trackIdsByPath } = await import('../src/lib/server/library/rekordbox');
  const db = new Database(':memory:');
  runMigrations(db);
  db.exec(`INSERT INTO artist (id, name) VALUES ('ar', 'A')`);
  db.exec(`INSERT INTO track (id, title, artist_id) VALUES ('tInPlace', 'x', 'ar'), ('tCopy', 'y', 'ar'), ('tHanded', 'z', 'ar')`);
  db.exec(`INSERT INTO audio_file (id, path, ownership, present) VALUES
    ('f1', '/m/in place.mp3', 'in_place', 1),
    ('o2', '/m/orig.mp3', 'in_place', 1), ('c2', '/B/orig.mp3', 'booth', 1),
    ('o3', '/K/kept.mp3', 'in_place', 1), ('c3', '/B/kept.mp3', 'booth', 1),
    ('f4', '/m/dead.mp3', 'in_place', 1)`);
  db.exec(`UPDATE audio_file SET copy_of = 'o2' WHERE id = 'c2'`);
  db.exec(`UPDATE audio_file SET copy_of = 'o3' WHERE id = 'c3'`);
  for (const [t, f] of [['tInPlace', 'f1'], ['tCopy', 'c2'], ['tHanded', 'c3'], ['gone', 'f4']]) {
    db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'file_path')`).run(t, f);
  }
  db.exec(`INSERT INTO handover_file (original_id, unit, from_path, kept_path, place, complete) VALUES ('o3', 'u', '/m/handed.mp3', '/K/kept.mp3', 'kept', 1)`);
  const m = trackIdsByPath(db);
  assert(m.get('/m/in place.mp3') === 'tInPlace' && m.get('/m/orig.mp3') === 'tCopy' && m.get('/B/orig.mp3') === 'tCopy', 'in place, and a copy by either path');
  assert(m.get('/m/handed.mp3') === 'tHanded', 'a handed-over original by its old path');
  assert(!m.has('/m/dead.mp3'), 'a link to a deleted track doesn\'t match');
  console.log('ok matching');
}

console.log('PASS verify-rekordbox-playlists');
