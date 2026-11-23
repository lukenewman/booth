/**
 * Music.app's playlists from its library export. Load-bearing claims:
 *  - built-in lists are skipped; folders, plain and smart playlists are told apart;
 *  - parents come from Parent Persistent ID;
 *  - entries keep their order and carry the track's Persistent ID and names,
 *    including a track with no file (which Booth's library reader skips).
 * Run: bun verify scripts/verify-music-playlists.ts
 */
import { readMusicPlaylists } from '../src/lib/server/sources/local/musicPlaylists';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const track = (id: number, pid: string, name: string, artist: string, loc: string | null) =>
  `<key>${id}</key><dict><key>Track ID</key><integer>${id}</integer><key>Persistent ID</key><string>${pid}</string><key>Name</key><string>${name}</string><key>Artist</key><string>${artist}</string><key>Album</key><string>LP</string>${loc ? `<key>Location</key><string>${loc}</string>` : ''}</dict>`;
const items = (ids: number[]) => `<key>Playlist Items</key><array>${ids.map((i) => `<dict><key>Track ID</key><integer>${i}</integer></dict>`).join('')}</array>`;
const xml = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>Tracks</key><dict>${track(1, 'AAA1', 'One', 'Ann', 'file:///m/1.m4a')}${track(2, 'AAA2', 'Two', 'Bob', 'file:///m/2.m4a')}${track(3, 'AAA3', 'Cloud', 'Cy', null)}</dict>
<key>Playlists</key><array>
<dict><key>Name</key><string>Library</string><key>Master</key><true/><key>Playlist Persistent ID</key><string>M</string>${items([1, 2, 3])}</dict>
<dict><key>Name</key><string>Music</string><key>Distinguished Kind</key><integer>4</integer><key>Playlist Persistent ID</key><string>D</string>${items([1, 2])}</dict>
<dict><key>Name</key><string>categories</string><key>Folder</key><true/><key>Playlist Persistent ID</key><string>F</string></dict>
<dict><key>Name</key><string>jungle / breaks</string><key>Parent Persistent ID</key><string>F</string><key>Playlist Persistent ID</key><string>P1</string>${items([2, 3, 1])}</dict>
<dict><key>Name</key><string>recent</string><key>Smart Info</key><data>AAAA</data><key>Smart Criteria</key><data>AAAA</data><key>Playlist Persistent ID</key><string>S1</string>${items([1])}</dict>
<dict><key>Name</key><string>empty</string><key>Playlist Persistent ID</key><string>P2</string></dict>
</array></dict></plist>`;

const lists = readMusicPlaylists(xml);
const by = new Map(lists.map((l) => [l.sourceId, l]));
assert(!by.has('M') && !by.has('D'), 'built-in lists skipped');
assert(by.get('F')!.kind === 'folder' && by.get('P1')!.kind === 'plain' && by.get('S1')!.kind === 'smart', 'kinds told apart');
assert(by.get('P1')!.parentId === 'F' && by.get('F')!.parentId === null, 'parents');
assert(JSON.stringify(by.get('P1')!.entries.map((e) => e.key)) === JSON.stringify(['AAA2', 'AAA3', 'AAA1']), 'order and persistent ids');
assert(by.get('P1')!.entries[1].title === 'Cloud' && by.get('P1')!.entries[1].artist === 'Cy', 'a track with no file still has its names');
assert(by.get('P2')!.entries.length === 0, 'an empty playlist reads as empty');
console.log('PASS verify-music-playlists');
