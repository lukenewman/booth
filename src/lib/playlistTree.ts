/** A playlist folder as both the server and the client see it. */
export interface PlaylistFolder { id: string; name: string; parentId: string | null }

export type TreeNode<P> = { kind: 'folder'; folder: PlaylistFolder; children: TreeNode<P>[] } | { kind: 'playlist'; playlist: P };

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * Folders and playlists as the sidebar shows them: folders first, then
 * playlists, each by name. A folder appears when it holds a playlist of this
 * section at any depth, or always when `keepEmpty` (the Playlists section,
 * where empty folders live).
 */
export function buildTree<P extends { id: string; name: string; folderId: string | null }>(folders: PlaylistFolder[], playlists: P[], keepEmpty: boolean): TreeNode<P>[] {
  const known = new Set(folders.map((f) => f.id));
  const level = (parentId: string | null): TreeNode<P>[] => {
    const subs = folders
      .filter((f) => (f.parentId && known.has(f.parentId) ? f.parentId : null) === parentId)
      .sort((a, b) => byName(a.name, b.name))
      .map((folder) => ({ kind: 'folder' as const, folder, children: level(folder.id) }))
      .filter((n) => keepEmpty || hasPlaylists(n));
    const items = playlists
      .filter((p) => (p.folderId && known.has(p.folderId) ? p.folderId : null) === parentId)
      .sort((a, b) => byName(a.name, b.name))
      .map((playlist) => ({ kind: 'playlist' as const, playlist }));
    return [...subs, ...items];
  };
  return level(null);
}

function hasPlaylists<P>(n: TreeNode<P>): boolean {
  return n.kind === 'playlist' || n.children.some(hasPlaylists);
}

/** "categories › deep" for a folder; '' for the top level. */
export function folderLabel(folders: PlaylistFolder[], folderId: string | null): string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id && byId.has(id) && !seen.has(id); id = byId.get(id)!.parentId) { seen.add(id); names.unshift(byId.get(id)!.name); }
  return names.join(' › ');
}
