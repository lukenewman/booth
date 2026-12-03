import { createHash } from 'node:crypto';

/**
 * Release keys for local tracks: which release a track joins, derived from its
 * tags, so Music.app's tracks, dropped files and folder files all group by the
 * same rule.
 */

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

export function albumGroupKey(t: AlbumGrouped): string | null {
  const album = t.album?.trim();
  if (!album) return null;
  const artist = (t.albumArtist ?? t.artist ?? '').trim();
  if (!artist) return null;
  const year = t.year ?? 0;
  return `${squashAlphanumLower(artist)}|${squashAlphanumLower(album)}|${year}`;
}

/**
 * The release external_id a set of tags belongs to: its album's, or for a
 * track with no album, a release of its own, like a single (BOO-188), so it
 * shows under Releases and can take genres and be managed like any other.
 * A single is keyed by artist and title; a file with no title tag at all
 * (`path` given) by where it is, since "track07" by nobody is not one song.
 * Undefined only when there's no title to name it by.
 */
export function releaseIdForTags(t: AlbumGrouped & { title?: string | null }, path?: string): string | undefined {
  const key = albumGroupKey(t);
  if (key) return syntheticReleaseId(key);
  const title = t.title?.trim();
  if (!title) return path ? singleReleaseId(`path|${path.normalize('NFC')}`) : undefined;
  const artist = (t.albumArtist ?? t.artist ?? '').trim();
  // Squashed like an album's key, but a title of no Latin letters or digits
  // keeps its own letters rather than squashing to nothing.
  const squash = (s: string) => squashAlphanumLower(s) || s.normalize('NFC').toLowerCase();
  return singleReleaseId(`${squash(artist)}|${squash(title)}|${t.year ?? 0}`);
}

const SINGLE_PREFIX = 'itunes-single:';

/** Whether a local release key names a loose track's own release rather than an album. */
export function isSingleReleaseKey(key: string | null | undefined): boolean {
  return !!key?.startsWith(SINGLE_PREFIX);
}

function singleReleaseId(key: string): string {
  return SINGLE_PREFIX + createHash('sha1').update(key).digest('hex').slice(0, 12);
}

export function syntheticReleaseId(groupKey: string): string {
  const h = createHash('sha1').update(groupKey).digest('hex').slice(0, 12);
  return `itunes-album:${h}`;
}
