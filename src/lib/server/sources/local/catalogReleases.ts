import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFile as parseAudioFile } from 'music-metadata';
import { resolvedArtworkRoot } from '$lib/server/library/artworkPath';
import type { SourceRelease } from '../types';
import { isSingleReleaseKey } from './release_key';

/**
 * A catalog's tracks grouped into releases, with the cover from the first
 * track's file. Shared by Music.app's catalog and rekordbox's, so an album is
 * the same release whichever lists it.
 */
export interface ReleaseFacts {
  /** The release the track joins (releaseIdForTags); a track without one is on no release. */
  releaseExternalId: string | undefined;
  title: string;
  artist: string;
  album?: string;
  albumArtist?: string;
  year?: number;
  /** The file, as a path or a file:// URL. */
  location: string;
}

export async function catalogReleases<T>(tracks: T[], of: (t: T) => ReleaseFacts): Promise<SourceRelease[]> {
  // A track with no album is a release of its own.
  const groups = new Map<string, ReleaseFacts[]>();
  for (const t of tracks) {
    const facts = of(t);
    const id = facts.releaseExternalId;
    if (!id) continue;
    const group = groups.get(id);
    if (group) group.push(facts);
    else groups.set(id, [facts]);
  }

  const releases: SourceRelease[] = [];
  // Process in parallel batches to keep sync fast without overwhelming the FS.
  const groupEntries = [...groups.entries()];
  const BATCH = 20;
  for (let i = 0; i < groupEntries.length; i += BATCH) {
    await Promise.all(
      groupEntries.slice(i, i + BATCH).map(async ([id, group]) => {
        const rep = group[0];
        const release: SourceRelease = {
          externalId: id,
          title: isSingleReleaseKey(id) ? rep.title : rep.album!,
          artist: (rep.albumArtist ?? rep.artist).trim(),
          year: rep.year,
          facets: { trackCount: group.length },
        };
        // The hash portion of the key for the cache filename; a single's
        // keeps its prefix so it can never share an album's file.
        const hash = id.replace('itunes-album:', '').replace(':', '-');
        const artworkUrls = await extractArtwork(rep.location, hash);
        if (artworkUrls) {
          release.thumbUrl = artworkUrls.thumbUrl;
          release.coverUrl = artworkUrls.coverUrl;
        }
        releases.push(release);
      }),
    );
  }
  return releases;
}

export function pickDefined<T extends Record<string, unknown>>(o: T): Partial<T> {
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

    const filePath = location.startsWith('file://') ? decodeURIComponent(new URL(location).pathname) : location;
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
