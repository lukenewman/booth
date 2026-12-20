import type { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { env } from '$lib/server/env';
import { readRekordboxCollection, type RekordboxTrack } from '../../cdj/rekordbox-xml';
import { bandcampHostFrom } from '../../genres/bandcampHost';
import { readRekordboxPlaylists } from '../../library/rekordboxPlaylists';
import { placeFinder, readBring, relocated, selectTracks, settleNumbers } from '../../library/rekordboxTracks';
import { readTags, type FileTags } from '../../library/tags';
import { catalogReleases, pickDefined } from './catalogReleases';
import { DATE_ADDED_KEY, DATE_ADDED_ORIGIN_KEY } from './date_overlay';
import type { Catalog } from './localResult';
import { releaseIdForTags } from './release_key';

/**
 * rekordbox's collection as a catalog (BOO-341), built the way Music.app's is.
 * It is read from Booth's own copy, which only an import replaces: moving,
 * deleting or re-exporting the original changes nothing until then.
 */

/** Booth's own copy of the export, beside its copy of a live iTunes library. */
export const rekordboxCopyPath = () => join(dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db')), 'rekordbox-collection.xml');

/** Null when rekordbox was never imported. Throws rather than let a lost copy take every track that came from it. */
export async function rekordboxCatalog(db: Database, boothRoot: string): Promise<Catalog | null> {
  const copy = rekordboxCopyPath();
  if (!existsSync(copy)) {
    if (!db.prepare(`SELECT 1 FROM catalog_entry WHERE catalog = 'rekordbox' LIMIT 1`).get()) return null;
    throw new Error('Booth’s copy of your rekordbox collection is missing. Import from rekordbox again in Settings.');
  }
  let entries: RekordboxTrack[];
  let playlists: ReturnType<typeof readRekordboxPlaylists>;
  try {
    entries = readRekordboxCollection(copy);
    playlists = readRekordboxPlaylists(readFileSync(copy, 'utf8'));
  } catch (e) {
    console.warn('[rekordbox] reading Booth’s copy failed:', e);
    throw new Error('Booth’s copy of your rekordbox collection is damaged. Import from rekordbox again in Settings.');
  }

  const leftOut = relocated(db, entries);
  settleNumbers(db, entries);
  const { tracks: selected } = selectTracks(db, entries, playlists, readBring(db) ?? { kind: 'none' }, { boothRoot });
  const albumArtists = await albumArtistsOf(db, selected);
  const tracks = selected.map((t) => {
    const artist = t.artist ?? '';
    const album = t.album ?? undefined;
    const albumArtist = albumArtists.get(t);
    const year = t.year ?? undefined;
    return {
      t, artist, album, albumArtist, year,
      title: t.title ?? basename(t.path, extname(t.path)),
      location: t.path,
      // An untitled file is on a release of its own, by where it is.
      releaseExternalId: releaseIdForTags({ title: t.title, artist, album, albumArtist, year }, t.path),
    };
  });

  return {
    id: 'rekordbox',
    fillFromTags: true,
    leftOut,
    releases: await catalogReleases(tracks, (x) => x),
    tracks: tracks.map(({ t, title, artist, album, releaseExternalId }) => ({
      catalogId: t.trackId,
      path: t.path,
      track: {
        title,
        artist,
        album,
        durationMs: t.durationMs ?? undefined,
        position: t.trackNumber != null ? String(t.trackNumber) : undefined,
        releaseExternalId,
        // Not its BPM, rating or plays: those are rekordbox's facts, from the cue and grid import.
        facets: pickDefined({
          [DATE_ADDED_KEY]: t.dateAdded ?? undefined,
          [DATE_ADDED_ORIGIN_KEY]: t.dateAdded ? 'reported' : undefined,
          genre: t.genre ?? undefined,
          kind: t.kind ?? undefined,
          bitRate: t.bitRate ?? undefined,
          sampleRate: t.sampleRate ?? undefined,
          bandcampHost: bandcampHostFrom(t.comment ?? undefined),
        }),
      },
    })),
  };
}

const TAG_READS = 8;

/**
 * The album artist, which rekordbox's export leaves out, from each file's own
 * tags: without it a compilation splits into one release per artist. Known
 * files' tags are in the file list; only new ones are read.
 */
async function albumArtistsOf(db: Database, tracks: RekordboxTrack[]): Promise<Map<RekordboxTrack, string>> {
  const nfc = (p: string) => p.normalize('NFC');
  const known = new Map(
    (db.prepare(`SELECT path, json_extract(tags, '$.albumArtist') AS albumArtist FROM audio_file WHERE tags IS NOT NULL`).all() as { path: string; albumArtist: string | null }[])
      .map((r) => [nfc(r.path), r.albumArtist]),
  );
  const placeOf = placeFinder(db);
  const out = new Map<RekordboxTrack, string>();
  const unread: { t: RekordboxTrack; place: string }[] = [];
  for (const t of tracks) {
    if (!t.album) continue; // a loose track is its own release whoever the album artist is
    const place = placeOf(t.path);
    const albumArtist = known.get(nfc(place));
    if (albumArtist === undefined) unread.push({ t, place });
    else if (albumArtist?.trim()) out.set(t, albumArtist);
  }
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(TAG_READS, unread.length) }, async () => {
    while (next < unread.length) {
      const { t, place } = unread[next++];
      let tags: FileTags | null = null;
      try { tags = await readTags(place); } catch { /* unreadable or gone: no album artist */ }
      if (tags?.albumArtist?.trim()) out.set(t, tags.albumArtist);
    }
  }));
  return out;
}
