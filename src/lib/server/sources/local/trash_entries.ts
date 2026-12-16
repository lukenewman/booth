import type { Database } from 'bun:sqlite';
import { handedOverPaths } from '../../handover/engine';
import { copiesByOriginal, fileByPath, knownPathsByNfc } from '../../library/fileList';
import { locatedPaths } from '../../library/locate';
import { normalizeFilePath } from '../../library/normalize';
import type { ITunesTrack } from './parse';

/**
 * iTunes entries pointing into the Trash (BOO-264). iTunes can list one song
 * twice: once at a file in the Trash, once at a good copy in the media folder.
 * iTunes plays the good one, so Booth leaves the other out instead of flagging
 * it. Only where the good copy is certain: same name, artist, size and length.
 */

/** The home Trash, or the one on another drive (`.Trashes/501`). */
export function inTrash(location: string): boolean {
  return /\/\.Trash(es)?\//.test(location);
}

export interface SongFacts { name?: string; artist?: string; album?: string; size?: number; totalTimeMs?: number; location?: string }

/** Each entry in the Trash → the same song's entries outside it, its own album's first. Entries with none aren't in the map. */
export function copiesOutsideTrash<T extends SongFacts>(entries: T[]): Map<T, T[]> {
  const keyOf = (e: T) =>
    e.name && e.artist && e.size && e.totalTimeMs
      ? JSON.stringify([e.name.normalize('NFC'), e.artist.normalize('NFC'), e.size, e.totalTimeMs])
      : null;
  const trashed = entries.filter((e) => e.location && inTrash(e.location) && keyOf(e));
  const out = new Map<T, T[]>();
  if (!trashed.length) return out;
  const good = new Map<string, T[]>();
  for (const e of entries) {
    const k = e.location && !inTrash(e.location) ? keyOf(e) : null;
    if (k) good.set(k, [...(good.get(k) ?? []), e]);
  }
  for (const t of trashed) {
    const copies = good.get(keyOf(t)!);
    if (copies) out.set(t, [...copies.filter((c) => c.album === t.album), ...copies.filter((c) => c.album !== t.album)]);
  }
  return out;
}

/** An entry left out, and the good copy that takes over what Booth kept on it. */
export interface LeftOutEntry {
  /** File rows the entry stood for: the one at its place, and the one this catalog id pointed at before iTunes moved it. */
  fileIds: string[];
  /** Where the good copy is. */
  copyPath: string;
}

/**
 * The entries without those in the Trash that have a good copy listed. One
 * stays in when Booth has better reason to go by what it knows: Booth manages
 * a copy of the file, the user pointed Booth at it somewhere else, or every
 * good copy is one the user took out of Booth (the song would vanish).
 */
export function leaveOutTrashed(db: Database, catalog: string, tracks: ITunesTrack[]): { tracks: ITunesTrack[]; leftOut: LeftOutEntry[] } {
  const found = copiesOutsideTrash(tracks);
  if (!found.size) return { tracks, leftOut: [] };

  const handedOver = handedOverPaths(db);
  const located = locatedPaths(db);
  const known = knownPathsByNfc(db);
  const copies = copiesByOriginal(db);
  const nfc = (p: string) => p.normalize('NFC');
  // Where Booth takes a listed path to be: see buildLocalResult.
  const placeOf = (t: ITunesTrack) => {
    const listed = normalizeFilePath(t.location);
    const kept = handedOver.get(nfc(listed)) ?? listed;
    return located.get(nfc(kept)) ?? kept;
  };
  const rowAt = (path: string) => fileByPath(db, known.get(nfc(path)) ?? path);
  const outside = new Set(tracks.map(placeOf).filter((p) => !inTrash(p)).map(nfc));
  const before = db.prepare(`SELECT f.id, f.path FROM catalog_entry ce JOIN audio_file f ON f.id = ce.file_id WHERE ce.catalog = ? AND ce.catalog_id = ?`);

  const usable = (t: ITunesTrack) => {
    const row = rowAt(placeOf(t));
    const copy = row && copies.get(row.id);
    const file = copy ? fileByPath(db, copy.path) : row;
    return !file?.excluded;
  };

  const out = new Set<ITunesTrack>();
  const leftOut: LeftOutEntry[] = [];
  for (const [entry, good] of found) {
    const place = placeOf(entry);
    if (!inTrash(place)) continue;
    const fileIds = new Set<string>();
    const here = rowAt(place);
    if (here) fileIds.add(here.id);
    const was = before.get(catalog, entry.persistentId ?? String(entry.trackId)) as { id: string; path: string } | null;
    // A file another entry lists now is that entry's.
    if (was && !outside.has(nfc(was.path))) fileIds.add(was.id);
    if ([...fileIds].some((id) => copies.has(id))) continue;
    const copy = good.find(usable);
    if (!copy) continue;
    out.add(entry);
    leftOut.push({ fileIds: [...fileIds], copyPath: normalizeFilePath(copy.location) });
  }
  return { tracks: tracks.filter((t) => !out.has(t)), leftOut };
}
