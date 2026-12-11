import { listFolders } from '$lib/server/library/playlistFolders';
import type { Database } from 'bun:sqlite';
import { parseGenreFilter } from '$lib/genreFilter';
import { listOpenFindings, listLeftMissing, openFindingCount } from '$lib/server/library/findings';
import { getPlaylist, listPlaylists } from '$lib/server/library/playlists';
import {
  getArtistDetail, getMembershipExternalIds, getReleaseDetail, getTrackDetail, listArtists, listReleases,
  listSourcesWithState, listTrackIds, listTracks, parseSort,
} from '$lib/server/library/queries';
import { SOURCE_META } from '$lib/server/library/sourceMeta';
import { listSyncRuns } from '$lib/server/library/sync_history';
import { listGenreVocabulary } from '$lib/server/genres/colors';

/**
 * What the library's read endpoints answer, apart from how they're served:
 * the desktop's SvelteKit routes and Booth Cloud's server both call these, so
 * search, paging and filters can't drift between the two. Cloud-safe: no disk.
 */

export interface ReadResult {
  status: number;
  body: unknown;
}

const ok = (body: unknown): ReadResult => ({ status: 200, body });
const notFound = (message: string): ReadResult => ({ status: 404, body: { message } });
const bad = (message: string): ReadResult => ({ status: 400, body: { message } });

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 200;

/**
 * Tri-state: absent means "no filter", so it must not collapse to a boolean —
 * `=== '1'` would turn every unfiltered list request into "vetted: false".
 */
function triState(raw: string | null): boolean | undefined {
  return raw === null ? undefined : raw === '1';
}

function paging(url: URL): { limit: number; offset: number } {
  const rawLimit = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT);
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(rawLimit) ? rawLimit : DEFAULT_LIMIT));
  const rawOffset = Number(url.searchParams.get('offset') ?? 0);
  const offset = Math.max(0, Number.isFinite(rawOffset) ? rawOffset : 0);
  return { limit, offset };
}

export function readReleases(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  return ok(listReleases(db, {
    source: p.get('source') ?? undefined,
    q: p.get('q') ?? undefined,
    ...paging(url),
    multiSource: p.get('multi_source') === 'true',
    sort: parseSort(p.get('sort')),
    vetted: triState(p.get('vetted')),
    hasStarred: p.get('has_starred') === '1',
    genre: parseGenreFilter(p),
    vinyl: p.get('vinyl') === '1',
  }));
}

export function readTracks(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  return ok(listTracks(db, {
    source: p.get('source') ?? undefined,
    q: p.get('q') ?? undefined,
    ...paging(url),
    multiSource: p.get('multi_source') === 'true',
    sort: parseSort(p.get('sort')),
    starred: triState(p.get('starred')),
    genre: parseGenreFilter(p),
  }));
}

export function readArtists(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  return ok(listArtists(db, {
    source: p.get('source') ?? undefined,
    q: p.get('q') ?? undefined,
    ...paging(url),
    multiSource: p.get('multi_source') === 'true',
    hasStarred: p.get('has_starred') === '1',
  }));
}

export function readReleaseDetail(db: Database, id: string): ReadResult {
  const d = getReleaseDetail(db, id);
  return d ? ok(d) : notFound(`release not found: ${id}`);
}

export function readTrackDetail(db: Database, id: string): ReadResult {
  const d = getTrackDetail(db, id);
  return d ? ok(d) : notFound(`track not found: ${id}`);
}

export function readArtistDetail(db: Database, id: string): ReadResult {
  const d = getArtistDetail(db, id);
  return d ? ok(d) : notFound(`artist not found: ${id}`);
}

export function readTrackIds(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  // "Play all" from a filtered view must queue the filtered set, so the genre filter applies here too.
  return ok({
    ids: listTrackIds(db, {
      source: p.get('source') ?? undefined,
      q: p.get('q') ?? undefined,
      multiSource: p.get('multi_source') === 'true',
      sort: parseSort(p.get('sort')),
      starred: triState(p.get('starred')),
      genre: parseGenreFilter(p),
    }),
  });
}

export function readMembership(db: Database, url: URL): ReadResult {
  const source = url.searchParams.get('source');
  if (!source) return bad('source query param required');
  const kind = url.searchParams.get('entityKind') ?? 'release';
  if (kind !== 'release' && kind !== 'track') return bad('invalid entityKind');
  return ok({ externalIds: getMembershipExternalIds(db, source, kind) });
}

export function readAttention(db: Database, url: URL): ReadResult {
  if (url.searchParams.get('count') === '1') return ok({ open: openFindingCount(db) });
  const findings = listOpenFindings(db);
  return ok({ open: findings.length, findings, left: listLeftMissing(db) });
}

/** → { genres, styles: [{ name, parents, slot, pinned, releases }] }, most-used style first. */
export function readGenres(db: Database): ReadResult {
  return ok(listGenreVocabulary(db));
}

export function readPlaylists(db: Database): ReadResult {
  return ok({ items: listPlaylists(db), folders: listFolders(db) });
}

export function readPlaylistDetail(db: Database, id: string): ReadResult {
  const d = getPlaylist(db, id);
  return d ? ok(d) : notFound(`playlist not found: ${id}`);
}

/** → the sources with their link counts and last sync, as `/api/sources` answers on the desktop. */
export function readSources(db: Database): ReadResult {
  return ok(listSourcesWithState(db, [...SOURCE_META]));
}

/** `knownSource`: whether the caller recognises the source id (the desktop asks its registry; the cloud asks the snapshot). */
export function readSyncRuns(db: Database, sourceId: string, url: URL, knownSource: boolean): ReadResult {
  if (!knownSource) return notFound(`unknown source: ${sourceId}`);
  const limitParam = Number(url.searchParams.get('limit'));
  const limit = Number.isFinite(limitParam) && limitParam > 0 && limitParam <= 200 ? limitParam : 20;
  return ok({ items: listSyncRuns(db, sourceId, limit) });
}
