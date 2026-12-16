import * as plist from 'plist';
import { copiesOutsideTrash, type SongFacts } from './trash_entries';

/**
 * Music.app's playlists and playlist folders, from its library export, for
 * importing into Booth. Built-in lists (the library itself, Music, Downloaded
 * and the like) are skipped. A smart playlist's items are the tracks it holds
 * now; its rules (an undocumented binary format) are not read.
 */
export interface SourceEntry {
  key: string; artist: string; title: string; album: string | null;
  /** The same song's other keys, best first, for when Booth left this entry out (its file is in the Trash, BOO-264). */
  sameSong?: string[];
}
export interface SourcePlaylist { sourceId: string; name: string; parentId: string | null; kind: 'folder' | 'plain' | 'smart'; entries: SourceEntry[] }

type Dict = Record<string, unknown>;

export function readMusicPlaylists(xml: string): SourcePlaylist[] {
  const parsed = plist.parse(xml) as { Tracks?: Record<string, Dict>; Playlists?: Dict[] };
  const tracks = new Map<number, SourceEntry>();
  for (const [id, t] of Object.entries(parsed.Tracks ?? {})) {
    const key = t['Persistent ID'];
    if (typeof key !== 'string') continue;
    tracks.set(Number(id), { key, artist: String(t['Artist'] ?? ''), title: String(t['Name'] ?? ''), album: typeof t['Album'] === 'string' ? t['Album'] : null });
  }
  const facts = Object.entries(parsed.Tracks ?? {}).map(([id, t]): SongFacts & { id: number } => ({
    id: Number(id), name: t['Name'] as string, artist: t['Artist'] as string, album: t['Album'] as string,
    size: t['Size'] as number, totalTimeMs: t['Total Time'] as number, location: t['Location'] as string,
  }));
  for (const [trashed, copies] of copiesOutsideTrash(facts)) {
    const entry = tracks.get(trashed.id);
    if (entry) entry.sameSong = copies.flatMap((c) => tracks.get(c.id)?.key ?? []);
  }
  const out: SourcePlaylist[] = [];
  for (const p of parsed.Playlists ?? []) {
    if (p['Master'] === true || p['Distinguished Kind'] !== undefined) continue;
    const sourceId = p['Playlist Persistent ID'];
    if (typeof sourceId !== 'string') continue;
    const kind = p['Folder'] === true ? 'folder' : 'Smart Info' in p || 'Smart Criteria' in p ? 'smart' : 'plain';
    const entries = kind === 'folder' ? [] : ((p['Playlist Items'] as Dict[] | undefined) ?? [])
      .map((i) => tracks.get(Number(i['Track ID'])))
      .filter((e): e is SourceEntry => !!e);
    out.push({ sourceId, name: String(p['Name'] ?? ''), parentId: typeof p['Parent Persistent ID'] === 'string' ? p['Parent Persistent ID'] : null, kind, entries });
  }
  return out;
}
