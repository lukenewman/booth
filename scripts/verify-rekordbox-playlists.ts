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
assert(satInGigs.length === 2 && satInGigs[1].sourceId.endsWith('#2'), `the second sibling of a name gets #2, got ${satInGigs.map((s) => s.sourceId)}`);
const satFolder = lists.find((l) => l.kind === 'folder' && l.name === 'Sat')!;
assert(satFolder && satFolder.sourceId !== sats.find((s) => s.parentId === null)!.sourceId, 'a folder and a playlist of the same name are distinct');
assert(JSON.stringify(readRekordboxPlaylists(xml).map((l) => l.sourceId)) === JSON.stringify(lists.map((l) => l.sourceId)), 'identities are stable across reads');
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

console.log('PASS verify-rekordbox-playlists');
