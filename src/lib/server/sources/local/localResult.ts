import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { applyCatalogMoves, movedFromListing, recordCatalogEntries, type CatalogRef } from '../../library/catalogs';
import { copiesByOriginal, fileById, fileByPath, trackedFilesUnder, knownPathsByNfc, scanFiles, type FileListDeps, type FileRow, type FileScanSummary } from '../../library/fileList';
import type { FileTags } from '../../library/tags';
import type { SourceRelease, SourceTrack } from '../types';
import { pickDefined } from './catalogReleases';
import { DATE_ADDED_KEY } from './date_overlay';
import { ingestedFromFiles } from './ingest';
import { isSingleReleaseKey } from './release_key';
import type { LeftOutEntry } from './trash_entries';
import { moveToCopy, restoreOrphanedCopies } from '../../library/findings';
import { handedOverPaths } from '../../handover/engine';
import { locatedPaths } from '../../library/locate';

/**
 * The local source's result, built from the file list.
 *
 * Files come from two places: locations a catalog lists (Music.app, rekordbox) and
 * Booth's own folder. Every file becomes at most one track, keyed by its
 * file-list id. Where a catalog lists the file, the catalog's facets are used,
 * and its names too, unless the file is a managed copy carrying Booth's tags:
 * then the copy's own names win (a rename lives in the file), and its release
 * key keeps it on the same release whatever it's called. A file in Booth's
 * folder that no catalog lists is built from its tags.
 *
 * Catalog-listed files that are missing on disk are still emitted, as they
 * were before, so their tracks and everything attached to them stay. A file
 * the user excluded from the needs-attention list is never emitted, so the
 * prune removes its track.
 */

export interface CatalogTrack {
  catalogId: string;
  /** Absolute path, already decoded from the catalog's URL form. */
  path: string;
  track: Omit<SourceTrack, 'externalId' | 'filePath' | 'durableId'>;
}

export interface Catalog {
  id: string;
  tracks: CatalogTrack[];
  releases: SourceRelease[];
  /** Files an entry no longer stands for, because it's at another one now: what Booth kept on them goes there. */
  leftOut?: LeftOutEntry[];
  /** The catalog leaves out facts the files have: BPM, rating and genre come from their tags where it gave none. */
  fillFromTags?: boolean;
}

/** A folder source as the sync found it. An offline folder (unplugged drive) has no files listed. */
export interface FolderInput {
  root: string;
  files: string[];
  online: boolean;
}

export interface LocalResult {
  tracks: SourceTrack[];
  releases: SourceRelease[];
  files: FileScanSummary;
  /** Tracks built from Booth's folder rather than a catalog. */
  boothTracked: number;
  /** Every file this sync asked about, excluded ones included (findings filter them). */
  fileIds: string[];
  /** Each folder source: how many files, and whether it could be read. */
  folders: { root: string; files: number; online: boolean }[];
  /** Files under offline folders: kept as they were, and findings about them are left alone. */
  offlineFileIds: string[];
}

export async function buildLocalResult(
  db: Database,
  input: { catalogs: Catalog[]; boothFiles: string[]; boothRoot?: string; folders?: FolderInput[]; groupIdFor: (t: FileTags, path?: string) => string | undefined },
  deps: FileListDeps,
): Promise<LocalResult> {
  // One file, one row, however each place spells its name: Music.app writes
  // some names decomposed, a folder walk returns them as stored on disk, and
  // the file system treats both as the same file. The file list's existing
  // spelling wins, then the first place to name it.
  const known = knownPathsByNfc(db);
  const chosen = new Map<string, string>();
  const canon = (path: string) => {
    const k = path.normalize('NFC');
    let s = chosen.get(k);
    if (!s) { s = known.get(k) ?? path; chosen.set(k, s); }
    return s;
  };
  // A handed-over original lives in the kept folder now, but an export made
  // before hand-over still lists its old path. Read that as the original, so
  // the track resolves to Booth's copy as before; a new row for the old path
  // would be a phantom missing file and a second claim on the track.
  const handedOver = handedOverPaths(db);
  const viaHandover = (path: string) => handedOver.get(path.normalize('NFC')) ?? path;
  // A missing file the user located (BOO-262): an export that still lists the
  // old path means the file where it is now.
  const located = locatedPaths(db);
  const viaLocated = (path: string) => located.get(path.normalize('NFC')) ?? path;
  const placeOf = (path: string) => canon(viaLocated(viaHandover(path)));
  const catalogs = input.catalogs.map((c) => ({ ...c, tracks: c.tracks.map((t) => ({ ...t, path: placeOf(t.path) })) }));
  const boothFiles = input.boothFiles.map(canon);
  // A folder that can't be read is offline. So is one that reads as empty
  // while tracks still come from it: an empty mount point (drive not
  // attached, share not mounted) looks exactly like that, and pruning on it
  // would take every star on the drive. Removing the folder is how its
  // tracks really go.
  const folders = (input.folders ?? []).map((f) => {
    const kept = f.online && f.files.length > 0 ? [] : trackedFilesUnder(db, f.root);
    const online = f.online && (f.files.length > 0 || kept.length === 0);
    return { ...f, online, files: online ? f.files.map(canon) : [], kept: online ? [] : kept };
  });
  // Booth's folder reading as empty while tracks still live in it is the same
  // thing: an unplugged drive, not deleted music. Its tracks stay as they
  // were, and nothing is raised about them until it's back.
  const boothKept = input.boothRoot && !boothFiles.length ? trackedFilesUnder(db, input.boothRoot) : [];
  const boothOffline = boothKept.length > 0;
  const offlineRows = [...folders.flatMap((f) => f.kept), ...boothKept];

  /** Entries whose file another catalog has since moved: where this one still lists it. */
  const listedAt = new Map<CatalogTrack, string>();
  const refsOf = (c: Catalog): CatalogRef[] => {
    const rel = new Map(c.releases.map((r) => [r.externalId, r]));
    return c.tracks.map((t) => {
      const r = t.track.releaseExternalId ? rel.get(t.track.releaseExternalId) : undefined;
      const no = t.track.position != null ? Number.parseInt(t.track.position, 10) : NaN;
      return {
        catalogId: t.catalogId,
        path: t.path,
        ...(listedAt.has(t) ? { location: listedAt.get(t) } : {}),
        names: { title: t.track.title, artist: t.track.artist, album: t.track.album, albumArtist: r?.artist, year: r?.year ?? undefined, trackNumber: Number.isFinite(no) ? no : undefined },
      };
    });
  };

  let catalogMoves = 0;
  for (const c of catalogs) catalogMoves += applyCatalogMoves(db, c.id, refsOf(c));
  // Two catalogs can list one file, and only one of them hear that it moved:
  // iTunes renames a folder, and rekordbox's copy lists the old place until
  // the next import. That entry is the file where it is now, not a second,
  // missing one.
  for (const c of catalogs) {
    const movedOn = movedFromListing(db, c.id);
    for (const t of c.tracks) {
      const now = movedOn.get(t.catalogId);
      if (!now || now.location !== t.path || existsSync(t.path)) continue;
      listedAt.set(t, t.path);
      t.path = now.path;
    }
  }

  // Booth's copies are always asked about, so a copy that went missing is
  // seen as missing rather than quietly not listed by the folder walk.
  const copies = copiesByOriginal(db);
  const wanted = [
    ...catalogs.flatMap((c) => c.tracks.map((t) => ({ path: t.path, ownership: 'in_place' as const }))),
    ...boothFiles.map((path) => ({ path, ownership: 'booth' as const })),
    ...(boothOffline ? [] : [...copies.values()].map((c) => ({ path: c.path, ownership: 'booth' as const }))),
    ...folders.filter((f) => f.online).flatMap((f) => f.files.map((path) => ({ path, ownership: 'in_place' as const }))),
  ];
  const { files, summary } = await scanFiles(db, wanted, deps);
  summary.moved += catalogMoves;
  for (const c of catalogs) recordCatalogEntries(db, c.id, refsOf(c), files);
  restoreOrphanedCopies(db, files, offlineRows);

  const tracks: SourceTrack[] = [];
  const releases = new Map<string, SourceRelease>();
  const emitted = new Set<string>();
  /** The file a track should point at: the original, or Booth's copy once it was taken over. */
  const standIn = (f: FileRow | undefined): FileRow | undefined => {
    const c = f && copies.get(f.id);
    return (c && (files.get(c.path) ?? fileByPath(db, c.path) ?? undefined)) || f;
  };

  // Before the prune takes their tracks. A file still asked about (iTunes
  // moved the row onto the good copy, a folder source lists it) keeps its own.
  const asked = new Set([...files.values()].map((f) => f.id));
  for (const l of catalogs.flatMap((c) => c.leftOut ?? [])) {
    const copy = standIn(files.get(placeOf(l.copyPath)));
    if (copy) for (const id of l.fileIds) if (!asked.has(id)) moveToCopy(db, id, copy.id);
  }

  // A managed copy carrying Booth's tags is named by them: what Booth wrote
  // into the file is what Booth shows, so a rename lives in the file. Its
  // release is the one its release key names, whatever it's called now.
  const catalogReleases = new Map(catalogs.flatMap((c) => c.releases.map((r) => [r.externalId, r] as const)));
  const ownedReleases = new Map<string, SourceRelease>();
  for (const c of catalogs) {
    // An album whose every track an earlier catalog named would be a release with nothing on it.
    const taken = (ct: CatalogTrack) => { const f = standIn(files.get(ct.path)); return !!f && emitted.has(f.id); };
    const mine = new Set(c.tracks.filter((ct) => !taken(ct)).map((ct) => ct.track.releaseExternalId));
    const named = new Set(c.tracks.map((ct) => ct.track.releaseExternalId));
    for (const r of c.releases) {
      if (releases.has(r.externalId) || (named.has(r.externalId) && !mine.has(r.externalId))) continue;
      releases.set(r.externalId, r);
    }
    for (const ct of c.tracks) {
      const file = standIn(files.get(ct.path));
      if (!file || file.excluded || emitted.has(file.id)) continue;
      if (c.fillFromTags) ct.track.facets = { ...pickDefined({ bpm: file.tags?.bpm, rating: file.tags?.rating, genre: file.tags?.genre }), ...ct.track.facets };
      emitted.add(file.id);
      const owned = ownedNames(file, input.groupIdFor);
      if (!owned) {
        tracks.push({ ...ct.track, externalId: file.id, durableId: true, filePath: file.path });
        continue;
      }
      tracks.push({ ...ct.track, ...owned.track, externalId: file.id, durableId: true, filePath: file.path });
      if (owned.release) {
        const fromCatalog = catalogReleases.get(owned.release.externalId) ?? (ct.track.releaseExternalId ? catalogReleases.get(ct.track.releaseExternalId) : undefined);
        ownedReleases.set(owned.release.externalId, { ...fromCatalog, ...owned.release, facets: fromCatalog?.facets ?? {} });
      }
    }
  }
  for (const [id, r] of ownedReleases) releases.set(id, r);

  const unlisted = (rows: (FileRow | undefined)[]) => {
    const out: FileRow[] = [];
    for (const row of rows) {
      const f = standIn(row);
      if (!f || f.excluded || emitted.has(f.id)) continue;
      emitted.add(f.id);
      out.push(f);
    }
    return out;
  };
  // Copies of files no catalog lists (a folder source's): the track stays what
  // it was. Built from the original, so its origin, date added and names don't
  // change, and emitted even when the copy or the original is out of reach:
  // a missing copy is a finding, never a lost track.
  const copied: SourceTrack[] = [];
  const copiedReleases: SourceRelease[] = [];
  for (const [originalId, c] of copies) {
    const copy = files.get(c.path) ?? fileByPath(db, c.path);
    if (!copy || copy.excluded || emitted.has(copy.id)) continue;
    const original = fileById(db, originalId);
    if (!original) continue;
    emitted.add(copy.id);
    const built = ingestedFromFiles([{ ...original, present: true, tags: original.tags ?? copy.tags }], input.groupIdFor, 'folder');
    for (const t of built.tracks) {
      const facets = { ...t.facets };
      // The original out of reach too: the copy's tags remember the date.
      if (facets[DATE_ADDED_KEY] === undefined && copy.tags?.booth.DATE_ADDED) facets[DATE_ADDED_KEY] = copy.tags.booth.DATE_ADDED;
      copied.push({ ...t, externalId: copy.id, filePath: copy.path, facets });
    }
    copiedReleases.push(...built.releases);
  }
  const ingested = ingestedFromFiles(unlisted([...boothFiles.map((path) => files.get(path)), ...boothKept]), input.groupIdFor);
  // A folder that can't be read right now (an unplugged drive) keeps its
  // tracks as they were: emitted from the file list without a scan, and left
  // out of findings, so a drive coming and going never prunes or floods.
  const folderFiles = folders.flatMap((f) => (f.online ? f.files.map((path) => files.get(path)) : f.kept));
  const fromFolders = ingestedFromFiles(unlisted(folderFiles), input.groupIdFor, 'folder');
  for (const built of [{ tracks: copied, releases: copiedReleases }, ingested, fromFolders]) {
    tracks.push(...built.tracks);
    for (const r of built.releases) if (!releases.has(r.externalId)) releases.set(r.externalId, r);
  }

  return {
    tracks,
    releases: [...releases.values()],
    files: summary,
    boothTracked: ingested.tracks.length,
    fileIds: [...new Set([...files.values()].map((f) => f.id))],
    folders: folders.map((f) => ({ root: f.root, files: f.online ? f.files.length : f.kept.length, online: f.online })),
    offlineFileIds: offlineRows.map((f) => f.id),
  };
}

/** A managed copy's own names, when it carries Booth's tags; otherwise null and the catalog's names stand. */
function ownedNames(file: FileRow, groupIdFor: (t: FileTags, path?: string) => string | undefined): { track: Partial<SourceTrack>; release: SourceRelease | null } | null {
  const t = file.tags;
  if (file.ownership !== 'booth' || !t || !t.title || !Object.keys(t.booth).length) return null;
  const releaseExternalId = t.booth.RELEASE_KEY || groupIdFor(t);
  return {
    track: { title: t.title, artist: (t.artist ?? '').trim(), album: t.album, position: t.trackNumber != null ? String(t.trackNumber) : undefined, releaseExternalId },
    release: !releaseExternalId ? null
      : isSingleReleaseKey(releaseExternalId) ? { externalId: releaseExternalId, title: t.title, artist: (t.albumArtist ?? t.artist ?? '').trim(), year: t.year }
      : t.album ? { externalId: releaseExternalId, title: t.album, artist: (t.albumArtist ?? t.artist ?? '').trim(), year: t.year } : null,
  };
}
