import { basename } from 'node:path';
import { attrs, decodedPath, IncompleteExportError } from '../cdj/rekordbox-xml';
import type { SourceEntry, SourcePlaylist } from '../sources/local/musicPlaylists';

/**
 * rekordbox's playlists and playlist folders, from its collection export, for
 * importing into Booth. `NODE Type="0"` is a folder and `Type="1"` a playlist;
 * the top ROOT folder isn't one of the person's. Entries reference collection
 * tracks by TrackID (`KeyType="0"`) or by location (`KeyType="1"`).
 *
 * The export has no playlist ids, so identity is the folder path plus name
 * (with #2, #3 for siblings sharing one); renaming in rekordbox reads as new.
 */
const SEP = '␟';

interface Track { path: string; title: string; artist: string; album: string | null }

const path = (location: string) => decodedPath(location)?.normalize('NFC') ?? null;

export function readRekordboxPlaylists(xml: string): SourcePlaylist[] {
  const start = xml.indexOf('<PLAYLISTS>');
  const end = xml.indexOf('</PLAYLISTS>');
  if (start < 0 || end < 0 || !xml.includes('</DJ_PLAYLISTS>')) throw new IncompleteExportError('the rekordbox export looks cut off');

  const byId = new Map<string, Track>();
  const byPath = new Map<string, Track>();
  const cStart = xml.indexOf('<COLLECTION');
  const cEnd = xml.indexOf('</COLLECTION>');
  if (cStart >= 0 && cEnd > cStart) {
    for (const m of xml.slice(cStart, cEnd).matchAll(/<TRACK\s([^>]*?)\/?>/g)) {
      const a = attrs(m[1]);
      const p = a.Location ? path(a.Location) : null;
      if (!a.TrackID || !p) continue;
      const t = { path: p, title: a.Name || basename(p), artist: a.Artist ?? '', album: a.Album || null };
      byId.set(a.TrackID, t);
      byPath.set(p, t);
    }
  }

  // Each open NODE remembers its own id; a child's id is built from its
  // parent's, so children of two same-named folders stay apart.
  type Open = { item: SourcePlaylist | null; keyType: string; id: string };
  const out: SourcePlaylist[] = [];
  const stack: Open[] = [];
  const ids = new Set<string>();
  const entryFor = (key: string, keyType: string): SourceEntry => {
    if (keyType === '1') {
      const p = path(key) ?? '';
      const t = byPath.get(p);
      return t ? { key: p, artist: t.artist, title: t.title, album: t.album } : { key: p, artist: '', title: p ? basename(p) : 'Unknown track', album: null };
    }
    const t = byId.get(key);
    return t ? { key: t.path, artist: t.artist, title: t.title, album: t.album } : { key: '', artist: '', title: 'Unknown track', album: null };
  };
  const open = (a: Record<string, string>): Open => {
    const parent = stack.at(-1);
    // The top ROOT folder is rekordbox's, not the person's.
    if (!parent && a.Type === '0' && a.Name === 'ROOT') return { item: null, keyType: '', id: '' };
    const kind = a.Type === '0' ? 'folder' : a.Type === '1' ? 'plain' : null;
    const base = `${kind === 'folder' ? 'f' : kind === 'plain' ? 'p' : 'x'}:${parent?.id ? parent.id + SEP : ''}${a.Name ?? ''}`;
    // A second sibling of the same name gets #2, and so on; the separator
    // can't appear in a name, so "Mix#2" never collides with the second "Mix".
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}${SEP}#${n}`;
    ids.add(id);
    if (!kind) return { item: null, keyType: '', id };
    const item: SourcePlaylist = { sourceId: id, name: a.Name ?? '', parentId: parent?.item?.kind === 'folder' ? parent.item.sourceId : null, kind, entries: [] };
    out.push(item);
    return { item, keyType: a.KeyType ?? '0', id };
  };

  for (const m of xml.slice(start, end).matchAll(/<(\/?)NODE\b([^>]*?)(\/?)>|<TRACK\s([^>]*?)\/?>/g)) {
    if (m[4] !== undefined) {
      const top = stack.at(-1);
      const key = attrs(m[4]).Key;
      if (top?.item?.kind === 'plain' && key !== undefined) top.item.entries.push(entryFor(key, top.keyType));
      continue;
    }
    if (m[1]) { stack.pop(); continue; }
    const node = open(attrs(m[2]));
    if (!m[3]) stack.push(node);
  }
  return out;
}
