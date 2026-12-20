import type { SourcePlaylist } from '../sources/local/musicPlaylists';

/**
 * The tracks in the chosen playlists, folders expanded, by the key their source
 * gives them: iTunes' persistent id, rekordbox's file path. A
 * listed song whose file is in the Trash counts its other copies too, since
 * those are what Booth keeps (BOO-264).
 */
export function scopeKeys(playlists: SourcePlaylist[], ids: string[]): Set<string> {
  const children = new Map<string, SourcePlaylist[]>();
  for (const p of playlists) {
    if (!p.parentId) continue;
    const list = children.get(p.parentId) ?? [];
    list.push(p);
    children.set(p.parentId, list);
  }
  const byId = new Map(playlists.map((p) => [p.sourceId, p]));
  const keys = new Set<string>();
  const seen = new Set<string>();
  const visit = (p: SourcePlaylist | undefined) => {
    if (!p || seen.has(p.sourceId)) return;
    seen.add(p.sourceId);
    for (const e of p.entries) {
      keys.add(e.key);
      for (const k of e.sameSong ?? []) keys.add(k);
    }
    for (const c of children.get(p.sourceId) ?? []) visit(c);
  };
  for (const id of ids) visit(byId.get(id));
  return keys;
}
