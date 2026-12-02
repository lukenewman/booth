import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFile as parseAudioFile } from 'music-metadata';
import { listAudioFiles, runInboxIngest } from './ingest';
import { buildLocalResult, type Catalog } from './localResult';
import { folderIsReadable, listFolderSources } from '../../library/folders';
import { audioFingerprint } from '../../library/fingerprint';
import { readTags } from '../../library/tags';
import { writeTags } from '../../library/tag_writer';
import { normalizeFilePath } from '../../library/normalize';
import { bandcampHostFrom } from '../../genres/bandcampHost';
import { withCompilationArtist } from './compilation';
import { resolvedInboxRoot, resolvedLibraryRoot } from './ingest_env';
import { env } from '$lib/server/env';
import type { Database } from 'bun:sqlite';
import { getDb } from '../../db';
import { originalLocations } from '../../handover/engine';
import {
  DATE_ADDED_KEY,
  DATE_ADDED_ORIGIN_KEY,
  DATE_ADDED_REPORTED_KEY,
  loadDateOverlay,
  mediaPathKey,
} from './date_overlay';
import { parseITunesLibrary, type ITunesTrack } from './parse';
import type { SourceRelease, SyncInput, SyncResult } from '../types';
import { resolvedArtworkRoot } from '$lib/server/library/artworkPath';

function squashAlphanumLower(s: string): string {
  return s.normalize('NFD').replace(/\p{Diacritic}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Takes the structural shape rather than an ITunesTrack so files ingested
 * through the drop folder group by exactly the same rule — a dropped track then
 * joins the album it belongs to instead of forming a release of its own.
 */
interface AlbumGrouped {
  album?: string | null;
  artist?: string | null;
  albumArtist?: string | null;
  year?: number | null;
}

function albumGroupKey(t: AlbumGrouped): string | null {
  const album = t.album?.trim();
  if (!album) return null;
  const artist = (t.albumArtist ?? t.artist ?? '').trim();
  if (!artist) return null;
  const year = t.year ?? 0;
  return `${squashAlphanumLower(artist)}|${squashAlphanumLower(album)}|${year}`;
}

/** The release external_id a set of tags belongs to, or undefined when untitled. */
export function releaseIdForTags(t: AlbumGrouped): string | undefined {
  const key = albumGroupKey(t);
  return key ? syntheticReleaseId(key) : undefined;
}

function syntheticReleaseId(groupKey: string): string {
  const h = createHash('sha1').update(groupKey).digest('hex').slice(0, 12);
  return `itunes-album:${h}`;
}

/**
 * The local sync: Music.app's library when one is set, Booth's folder, the
 * drop folder and any folder sources. Each part is optional, so someone whose
 * music is only folders syncs without ever setting up Music.app (BOO-173).
 */
export async function syncITunesLibrary(): Promise<SyncResult> {
  const db = getDb();
  const xmlPath = env.ITUNES_XML_PATH?.trim();
  if (!xmlPath && catalogHasEntries(db, 'music')) {
    // Music.app's tracks came from a library that is no longer set. Syncing
    // without it would prune every one of them, stars and playlists with
    // them; losing a setting must never do that.
    throw new Error(
      'The Apple Music library file is no longer set, but tracks came from it. Choose the library again in Your library.',
    );
  }
  const music = xmlPath ? await musicCatalog(xmlPath) : null;
  const input = music?.input;

  // The drop folder moves settled files into Booth's folder first, so this
  // sync already sees them.
  const inboxRoot = resolvedInboxRoot();
  const libraryRoot = resolvedLibraryRoot();
  // Drops are checked against the library by audio and tagged on arrival.
  const knownAudio = db.prepare(`SELECT 1 FROM audio_file WHERE fingerprint = ? AND present = 1 AND excluded = 0`);
  const ingest = await runInboxIngest(inboxRoot, libraryRoot, {
    fingerprint: audioFingerprint,
    writeTags: (path, facts) => writeTags(path, facts),
    known: (fp) => !!knownAudio.get(fp),
  });

  // Folder sources: a folder that can't be read (an unplugged drive) is
  // offline, and keeps its tracks as they were.
  const folders = listFolderSources(db).map((f) => {
    const online = folderIsReadable(f.path);
    return { root: f.path, online, files: online ? listAudioFiles(f.path) : [] };
  });

  const built = await buildLocalResult(
    db,
    { catalogs: music ? [music.catalog] : [], boothFiles: listAudioFiles(libraryRoot), boothRoot: libraryRoot, folders, groupIdFor: releaseIdForTags },
    { fingerprint: audioFingerprint, readTags },
  );

  return {
    tracks: built.tracks,
    releases: built.releases,
    ...(input ? { input } : {}),
    files: built.files,
    fileIds: built.fileIds,
    offlineFileIds: built.offlineFileIds,
    ...(built.folders.length ? { folders: built.folders } : {}),
    ingest: {
      ingested: ingest.ingested,
      waiting: ingest.waiting,
      failed: ingest.failed,
      tracked: built.boothTracked,
      alreadyHave: ingest.alreadyHave,
    },
  };
}

function catalogHasEntries(db: Database, catalog: string): boolean {
  return !!db.prepare(`SELECT 1 FROM catalog_entry WHERE catalog = ? LIMIT 1`).get(catalog);
}

/** Music.app's library as a catalog, plus what was read to build it. */
async function musicCatalog(xmlPath: string): Promise<{ catalog: Catalog; input: SyncInput }> {
  const lib = parseITunesLibrary(xmlPath);
  // Multi-artist compilations with no album artist group as one record
  // (see compilation.ts), not one per track artist.
  const libTracks = withCompilationArtist(lib.tracks);
  const input: SyncInput = {
    path: xmlPath,
    mtime: statSync(xmlPath).mtime.toISOString(),
    generatedAt: lib.generatedAt,
  };

  // Group tracks by album.
  const groups = new Map<string, { groupKey: string; tracks: ITunesTrack[] }>();
  for (const t of libTracks) {
    const groupKey = albumGroupKey(t);
    if (!groupKey) continue;
    const id = syntheticReleaseId(groupKey);
    let g = groups.get(id);
    if (!g) {
      g = { groupKey, tracks: [] };
      groups.set(id, g);
    }
    g.tracks.push(t);
  }

  const releases: SourceRelease[] = [];
  // Process in parallel batches to keep sync fast without overwhelming the FS.
  const groupEntries = [...groups.entries()];
  const BATCH = 20;
  for (let i = 0; i < groupEntries.length; i += BATCH) {
    await Promise.all(
      groupEntries.slice(i, i + BATCH).map(async ([id, g]) => {
        const rep = g.tracks[0];
        const release: SourceRelease = {
          externalId: id,
          title: rep.album!,
          artist: (rep.albumArtist ?? rep.artist).trim(),
          year: rep.year,
          facets: { trackCount: g.tracks.length },
        };
        // Extract the sha1 hash portion from "itunes-album:{hash}" for the cache filename.
        const hash = id.replace('itunes-album:', '');
        const artworkUrls = await extractArtwork(rep.location, hash);
        if (artworkUrls) {
          release.thumbUrl = artworkUrls.thumbUrl;
          release.coverUrl = artworkUrls.coverUrl;
        }
        releases.push(release);
      }),
    );
  }

  // Acquisition dates recovered from the old MacBook's library, applied here
  // rather than as a one-off backfill: this sync re-parses the live export on
  // every server boot and would overwrite a directly-written facet each time.
  const overlay = loadDateOverlay(getDb());
  // Once Music.app plays Booth's copies (hand-over), its export lists their
  // paths; the history is keyed by the original's place in the media folder.
  const toOriginal = originalLocations(getDb());

  // Music.app as a catalog: it describes files by location under its
  // Persistent ID, and the file list turns locations into tracks. Names and
  // facets are Music.app's, exactly as before; only identity has moved.
  const catalog: Catalog = {
    id: 'music',
    releases,
    tracks: libTracks.map((t) => {
      const groupKey = albumGroupKey(t);
      const asOriginal = toOriginal(normalizeFilePath(t.location));
      const recovered = overlay.get(mediaPathKey(asOriginal === normalizeFilePath(t.location) ? t.location : encodeURI(asOriginal)));
      return {
        // Persistent ID, not Track ID: Music.app renumbers Track IDs on purge
        // or re-export. Fall back only if the XML somehow omits it.
        catalogId: t.persistentId ?? String(t.trackId),
        path: normalizeFilePath(t.location),
        track: {
          title: t.name,
          artist: t.artist,
          album: t.album,
          durationMs: t.totalTimeMs,
          position: t.trackNumber != null ? String(t.trackNumber) : undefined,
          releaseExternalId: groupKey ? syntheticReleaseId(groupKey) : undefined,
          facets: pickDefined({
            bpm: t.bpm,
            rating: t.rating,
            playCount: t.playCount,
            [DATE_ADDED_KEY]: recovered?.dateAdded ?? t.dateAdded,
            [DATE_ADDED_REPORTED_KEY]: t.dateAdded,
            [DATE_ADDED_ORIGIN_KEY]: recovered ? 'recovered' : 'reported',
            kind: t.kind,
            bitRate: t.bitRate,
            sampleRate: t.sampleRate,
            genre: t.genre,
            bandcampHost: bandcampHostFrom(t.comment),
          }),
        },
      };
    }),
  };

  return { catalog, input };
}

function pickDefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) {
    if (o[k] !== undefined) out[k] = o[k];
  }
  return out;
}

/**
 * Read embedded cover art from an audio file and cache it in the artwork folder (~/.booth/artwork unless BOOTH_ARTWORK_PATH).
 * Returns the local API URLs for the cached image, or null if no artwork found.
 * Skips file I/O on subsequent calls when the cache file already exists.
 */
async function extractArtwork(
  location: string,
  hash: string,
): Promise<{ thumbUrl: string; coverUrl: string } | null> {
  try {
    const ext = cachedArtworkExt(hash);
    if (ext) {
      const url = `/api/artwork/itunes-${hash}.${ext}`;
      return { thumbUrl: url, coverUrl: url };
    }

    const filePath = decodeURIComponent(new URL(location).pathname);
    const metadata = await parseAudioFile(filePath, { duration: false, skipCovers: false });
    const picture = metadata.common.picture?.[0];
    if (!picture) return null;

    const imgExt = picture.format === 'image/png' ? 'png' : 'jpg';
    const dir = resolvedArtworkRoot();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `itunes-${hash}.${imgExt}`), picture.data);

    const url = `/api/artwork/itunes-${hash}.${imgExt}`;
    return { thumbUrl: url, coverUrl: url };
  } catch {
    return null;
  }
}

/** Returns the extension of an already-cached artwork file, or null if not cached. */
function cachedArtworkExt(hash: string): string | null {
  for (const ext of ['jpg', 'png']) {
    if (existsSync(join(resolvedArtworkRoot(), `itunes-${hash}.${ext}`))) return ext;
  }
  return null;
}
