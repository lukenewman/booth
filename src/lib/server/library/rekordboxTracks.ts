import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import type { RekordboxTrack } from '../cdj/rekordbox-xml';
import { handedOverPaths } from '../handover/engine';
import type { SourcePlaylist } from '../sources/local/musicPlaylists';
import { looksLikeAnotherLibrary } from '../sources/local/music_live';
import { inTrash, type LeftOutEntry } from '../sources/local/trash_entries';
import { isUnder } from './fileList';
import { folderIsReadable, listFolderSources } from './folders';
import { locatedPaths } from './locate';
import { scopeKeys } from './playlistScope';
import { trackIdsByPath } from './rekordbox';

/**
 * Which of rekordbox's entries are tracks in Booth, and which tracks a newer
 * export would take out (BOO-341). As with iTunes (itunes_scope.ts), the
 * choice only decides what comes in: a track that came from rekordbox stays
 * while rekordbox still lists it.
 *
 * Unlike iTunes' persistent ids, rekordbox's track numbers start over when a
 * collection is re-created, so an entry is the one Booth knows when it's at
 * the same path, or else has the same number and is still the same song (sameSong).
 */
export type Bring = { kind: 'library' } | { kind: 'playlists'; picked: PickedPlaylist[] } | { kind: 'none' };
/** A folder's id stands for everything under it, now and later. The name is for when the export no longer has it. */
export interface PickedPlaylist { id: string; name: string }

/** null: never asked. */
export function readBring(db: Database): Bring | null {
  const r = db.prepare(`SELECT bring, picked FROM rekordbox_choice WHERE id = 1`).get() as { bring: string | null; picked: string | null } | null;
  if (r?.bring === 'library' || r?.bring === 'none') return { kind: r.bring };
  if (r?.bring === 'playlists') return { kind: 'playlists', picked: JSON.parse(r.picked ?? '[]') as PickedPlaylist[] };
  return null;
}

/** Saved on the cue and grid choices' row: call saveImportChoices first. */
export function saveBring(db: Database, b: Bring): void {
  const { changes } = db.prepare(`UPDATE rekordbox_choice SET bring = ?, picked = ? WHERE id = 1`).run(b.kind, b.kind === 'playlists' ? JSON.stringify(b.picked) : null);
  if (!changes) throw new Error('no rekordbox choices to save what comes in beside');
}

export interface Selection {
  /** Entries that are tracks: in the choice with their file there, or already in Booth from rekordbox. */
  tracks: RekordboxTrack[];
  /** Entries among `tracks` with no Booth track yet. */
  newTracks: number;
  /** Entries in the choice whose file can't be found and that aren't in Booth. */
  missingFiles: number;
  /** Picked playlists or folders the export no longer has, by name. */
  gone: string[];
}

const nfc = (p: string) => p.normalize('NFC');
const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  !!a?.trim() && !!b?.trim() && nfc(a).trim().toLowerCase() === nfc(b).trim().toLowerCase();

/** One entry per file: rekordbox can list a file twice, and the last entry wins, as for its cues. */
function onePerFile(tracks: RekordboxTrack[]): RekordboxTrack[] {
  const byFile = new Map<string, RekordboxTrack>();
  for (const t of tracks) byFile.set(nfc(t.path), t);
  return [...byFile.values()];
}

/** Where Booth takes a listed path to be, as buildLocalResult does: a handed-over or located file's old path means where it is now. */
export function placeFinder(db: Database): (path: string) => string {
  const handedOver = handedOverPaths(db);
  const located = locatedPaths(db);
  return (path) => {
    const kept = handedOver.get(nfc(path)) ?? path;
    return located.get(nfc(kept)) ?? kept;
  };
}

interface Known { number: string; fileId: string; location: string; path: string; names: string | null; durationMs: number | null }

const SAME_LENGTH_MS = 1000; // the export's lengths are whole seconds

/**
 * Whether an entry at another path, under a number Booth knows, is still the
 * same song. Title and artist together say so. One alone doesn't: DJs have many
 * tracks by one artist, and many called "Intro". Then the length has to agree
 * too, with nothing left at the old place, as when a file was moved and retitled.
 */
function sameSong(row: Known, t: RekordboxTrack): boolean {
  const names = JSON.parse(row.names ?? '{}') as { title?: string; artist?: string };
  const title = sameName(t.title, names.title);
  const artist = sameName(t.artist, names.artist);
  if (title && artist) return true;
  if (!title && !artist) return false;
  return row.durationMs != null && t.durationMs != null && Math.abs(row.durationMs - t.durationMs) <= SAME_LENGTH_MS && !existsSync(row.path);
}

/** Files the user took out of Booth, at their own place or through Booth's copy. */
const removedPaths = (db: Database): Set<string> =>
  new Set(
    (db.prepare(
      `SELECT path FROM audio_file WHERE excluded <> 0
       UNION SELECT o.path FROM audio_file o JOIN audio_file c ON c.copy_of = o.id WHERE c.excluded <> 0`,
    ).all() as { path: string }[]).map((r) => nfc(r.path)),
  );

/** Each rekordbox entry Booth has, and the export's entry for it now, if any. One entry answers for at most one. */
function matchKnown(db: Database, entries: RekordboxTrack[]): Map<Known, RekordboxTrack | null> {
  const rows = db
    .prepare(`SELECT ce.catalog_id AS number, ce.file_id AS fileId, ce.location, f.path, ce.names,
              (SELECT t.duration_ms FROM source_link sl JOIN track t ON t.id = sl.entity_id
                WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id) AS durationMs
         FROM catalog_entry ce JOIN audio_file f ON f.id = ce.file_id WHERE ce.catalog = 'rekordbox'`)
    .all() as Known[];
  const out = new Map<Known, RekordboxTrack | null>();
  if (!rows.length) return out;
  const placeOf = placeFinder(db);
  const byPath = new Map<string, RekordboxTrack>();
  for (const t of entries) byPath.set(nfc(placeOf(t.path)), t);
  for (const t of entries) byPath.set(nfc(t.path), t);
  const byNumber = new Map(entries.map((t) => [t.trackId, t]));
  const removed = removedPaths(db);

  const claimed = new Set<RekordboxTrack>();
  const claim = (row: Known, t: RekordboxTrack | undefined) => {
    const free = t && !claimed.has(t) ? t : null;
    if (free) claimed.add(free);
    out.set(row, free);
  };
  for (const r of rows) claim(r, byPath.get(nfc(r.location)) ?? byPath.get(nfc(r.path)));
  // By number only once every path has had its say: in a re-created collection the number is another file's.
  for (const r of rows) {
    if (out.get(r)) continue;
    const t = byNumber.get(r.number);
    // Onto a file taken out of Booth, the track would go with it: it leaves instead, and is counted.
    if (t && !removed.has(nfc(placeOf(t.path))) && sameSong(r, t)) claim(r, t);
  }
  return out;
}

/** Used by both the preview and the sync, so the counts shown are what happens. */
export function selectTracks(
  db: Database,
  tracks: RekordboxTrack[],
  playlists: SourcePlaylist[],
  bring: Bring,
  opts: { boothRoot: string; exists?: (p: string) => boolean },
): Selection {
  const exists = opts.exists ?? existsSync;
  // Files in Booth's own folder are Booth's: the sync finds them there.
  const entries = onePerFile(tracks).filter((t) => !isUnder(t.path, opts.boothRoot));
  const alreadyIn = new Set([...matchKnown(db, entries).values()].filter((t) => t !== null));
  const picked = bring.kind === 'playlists' ? scopeKeys(playlists, bring.picked.map((p) => p.id)) : null;
  const inChoice = (t: RekordboxTrack) => bring.kind === 'library' || !!picked?.has(nfc(t.path));

  const placeOf = placeFinder(db);
  const inBooth = trackIdsByPath(db);
  const removed = removedPaths(db);

  const out: Selection = { tracks: [], newTracks: 0, missingFiles: 0, gone: [] };
  for (const t of entries) {
    const isIn = alreadyIn.has(t);
    if (!isIn && !inChoice(t)) continue;
    const place = placeOf(t.path);
    const known = isIn || inBooth.has(nfc(t.path)) || inBooth.has(nfc(place)) || removed.has(nfc(place));
    if (isIn || (!inTrash(place) && exists(place))) {
      out.tracks.push(t);
      if (!known) out.newTracks++;
    } else if (!known) out.missingFiles++;
  }
  if (bring.kind === 'playlists') {
    const there = new Set(playlists.map((p) => p.sourceId));
    out.gone = bring.picked.filter((p) => !there.has(p.id)).map((p) => p.name);
  }
  return out;
}

export interface Leaving { tracks: number; starred: number; withNotes: number; inPlaylists: number; anotherLibrary: boolean }

/** What replacing the copy with this export takes out of Booth: tracks only rekordbox brought, and what's on them. */
export function whatLeaves(db: Database, tracks: RekordboxTrack[]): Leaving {
  const known = matchKnown(db, onePerFile(tracks));
  const unlisted = [...known].filter(([, t]) => !t).map(([row]) => row);
  // A file Booth copied has its track on the copy, so no track is found here and none leaves.
  const trackOf = db.prepare(
    `SELECT t.starred_at, t.note, EXISTS (SELECT 1 FROM playlist_track pt WHERE pt.track_id = t.id) AS listed
       FROM audio_file f
       JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id
       JOIN track t ON t.id = sl.entity_id
      WHERE f.id = ? AND f.ownership = 'in_place'
        AND NOT EXISTS (SELECT 1 FROM catalog_entry ce WHERE ce.file_id = f.id AND ce.catalog <> 'rekordbox')
        AND NOT EXISTS (SELECT 1 FROM source_link o WHERE o.entity_kind = 'track' AND o.entity_id = t.id AND o.source <> 'local')`,
  );
  // A folder keeps the tracks it lists, and all of its tracks while it can't be read.
  const folders = listFolderSources(db).map((f) => ({ path: f.path, readable: folderIsReadable(f.path) }));
  const inFolder = (path: string) => folders.some((f) => isUnder(path, f.path) && (!f.readable || existsSync(path)));
  const leaving = unlisted
    .filter((r) => !inFolder(r.path))
    .map((r) => trackOf.get(r.fileId) as { starred_at: string | null; note: string | null; listed: number } | null)
    .filter((t) => t !== null);
  return {
    tracks: leaving.length,
    starred: leaving.filter((t) => t.starred_at).length,
    withNotes: leaving.filter((t) => t.note).length,
    inPlaylists: leaving.filter((t) => t.listed).length,
    anotherLibrary: looksLikeAnotherLibrary({ imported: known.size, matched: known.size - unlisted.length }),
  };
}

/**
 * Tracks rekordbox now lists at another file. Usually Booth's file row moves
 * there, but not when Booth already has that file, from a folder or iTunes:
 * then the old file's track leaves, and what's on it goes to the one that stays.
 */
export function relocated(db: Database, tracks: RekordboxTrack[]): LeftOutEntry[] {
  const placeOf = placeFinder(db);
  return [...matchKnown(db, onePerFile(tracks))]
    .filter(([row, t]) => t && nfc(t.path) !== nfc(row.location) && nfc(placeOf(t.path)) !== nfc(row.path))
    .map(([row, t]) => ({ fileIds: [row.fileId], copyPath: t!.path }));
}

/**
 * Before a catalog is built: entries listed under a new number follow it, and
 * a number now on another song is forgotten. The shared catalog code follows
 * a file by number alone, so left as they were, a reused number would hand one
 * song's track to another.
 */
export function settleNumbers(db: Database, tracks: RekordboxTrack[]): void {
  const entries = onePerFile(tracks);
  const listed = new Set(entries.map((t) => t.trackId));
  const changed = [...matchKnown(db, entries)].filter(([row, t]) => (t ? t.trackId !== row.number : listed.has(row.number)));
  if (!changed.length) return;
  const rowOf = db.prepare(`SELECT * FROM catalog_entry WHERE catalog = 'rekordbox' AND catalog_id = ?`);
  const drop = db.prepare(`DELETE FROM catalog_entry WHERE catalog = 'rekordbox' AND catalog_id = ?`);
  const add = db.prepare(`INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at, names) VALUES ('rekordbox', ?, ?, ?, ?, ?)`);
  db.transaction(() => {
    // Every old number goes before any new one is written: numbers swap places.
    const kept = changed.map(([row, t]) => ({ t, full: rowOf.get(row.number) as { file_id: string; location: string; seen_at: string; names: string | null } }));
    for (const [row] of changed) drop.run(row.number);
    for (const { t, full } of kept) if (t) add.run(t.trackId, full.file_id, full.location, full.seen_at, full.names);
  })();
}
