/**
 * The sidebar's tree: folders and playlists, sorted by name, folders first; a folder
 * shows only when it holds something of this section, unless empties are kept.
 * Run: bun verify scripts/verify-playlist-tree.ts
 */
import { buildTree, folderLabel } from '../src/lib/playlistTree';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const folders = [
  { id: 'F1', name: 'categories', parentId: null },
  { id: 'F2', name: 'deep', parentId: 'F1' },
  { id: 'F3', name: 'empty', parentId: null },
];
const plain = [
  { id: 'a', name: 'ambient', folderId: 'F1' },
  { id: 'b', name: 'Breaks', folderId: 'F2' },
  { id: 'z', name: 'zzz', folderId: null },
];
const shape = (nodes: ReturnType<typeof buildTree>): unknown =>
  nodes.map((n) => (n.kind === 'folder' ? { [n.folder.name]: shape(n.children) } : (n.playlist as { name: string }).name));

let t = buildTree(folders, plain, true);
assert(JSON.stringify(shape(t)) === JSON.stringify([{ categories: [{ deep: ['Breaks'] }, 'ambient'] }, { empty: [] }, 'zzz']), `folders first, by name, nested; got ${JSON.stringify(shape(t))}`);
t = buildTree(folders, [{ id: 'g', name: 'Gig', folderId: 'F2' }], false);
assert(JSON.stringify(shape(t)) === JSON.stringify([{ categories: [{ deep: ['Gig'] }] }]), `only folders holding something here, got ${JSON.stringify(shape(t))}`);
assert(folderLabel(folders, 'F2') === 'categories › deep' && folderLabel(folders, null) === '', 'labels');
console.log('PASS verify-playlist-tree');
