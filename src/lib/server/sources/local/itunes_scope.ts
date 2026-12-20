import { env, setEnv } from '../../env';
import { writeSetting } from '../../settings';
import type { ITunesTrack } from './parse';
import { copiesOutsideTrash } from './trash_entries';

export { scopeKeys } from '../../library/playlistScope';

/**
 * What comes in from iTunes (BOO-324): the whole library, or only the tracks
 * in some playlists. Chosen playlists only decide what comes in: a track
 * already in Booth stays while iTunes still lists it, even after it leaves
 * those playlists, so editing a playlist never costs stars or notes. Switching
 * either way removes nothing.
 *
 * Saved in the settings file: `ITUNES_SCOPE=playlists` and the playlists'
 * persistent ids in `ITUNES_SCOPE_PLAYLISTS`. A folder's id stands for every
 * playlist under it, now and later.
 */
export type ItunesScope = { kind: 'library' } | { kind: 'playlists'; ids: string[] };

export function readScope(): ItunesScope {
  if (env.ITUNES_SCOPE !== 'playlists') return { kind: 'library' };
  const ids = (env.ITUNES_SCOPE_PLAYLISTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return { kind: 'playlists', ids };
}

export function saveScope(scope: ItunesScope): void {
  const ids = scope.kind === 'playlists' ? scope.ids.filter((id) => /^[0-9A-Za-z]+$/.test(id)).join(',') : '';
  writeSetting('ITUNES_SCOPE', scope.kind);
  setEnv('ITUNES_SCOPE', scope.kind);
  writeSetting('ITUNES_SCOPE_PLAYLISTS', ids);
  setEnv('ITUNES_SCOPE_PLAYLISTS', ids);
}

/**
 * The tracks that come in: in the chosen playlists, or already in Booth
 * (`alreadyIn`, catalog ids). A kept entry in the Trash keeps its good copies
 * listed too: they take over its stars and notes (BOO-264).
 */
export function tracksInScope(tracks: ITunesTrack[], inPlaylists: Set<string>, alreadyIn: Set<string> = new Set()): ITunesTrack[] {
  // As the catalog names them: see musicCatalog.
  const idOf = (t: ITunesTrack) => t.persistentId ?? String(t.trackId);
  const keep = new Set(tracks.filter((t) => inPlaylists.has(idOf(t)) || alreadyIn.has(idOf(t))));
  for (const [trashed, copies] of copiesOutsideTrash(tracks)) {
    if (keep.has(trashed)) for (const c of copies) keep.add(c);
  }
  return tracks.filter((t) => keep.has(t));
}
