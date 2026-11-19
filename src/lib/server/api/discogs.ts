import type { Database } from 'bun:sqlite';
import type { SearchHit } from '$lib/discogs/group';
import type { Identifier } from '$lib/discogs/runout';
import { DiscogsError, type DiscogsClient } from '$lib/server/sources/discogs/client';
import {
  buildFormatLabel,
  stripDisambiguation,
  type DiscogsFormat,
} from '$lib/server/sources/discogs/format';
import { fetchReleaseMedia } from '$lib/server/sources/discogs/media';

/**
 * What the Discogs read endpoints answer, apart from how they're served: the
 * desktop's SvelteKit routes and Booth Cloud's server both call these with
 * their own client, so search, release detail and photos can't drift between
 * the two. Cloud-safe: no disk, no env.
 */

export interface DiscogsResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

const ok = (body: unknown): DiscogsResult => ({ status: 200, body });

/**
 * A Discogs error as the desktop's routes answer it: Discogs's payload and
 * status, with Retry-After on a rate limit. Anything else is unexpected.
 */
export function discogsFailure(e: unknown): DiscogsResult {
  if (e instanceof DiscogsError) {
    const retryAfter = e.status === 429 ? e.payload.retryAfter : undefined;
    return {
      status: e.status,
      body: e.payload,
      ...(retryAfter !== undefined ? { headers: { 'Retry-After': String(retryAfter) } } : {}),
    };
  }
  return { status: 500, body: { message: 'Unexpected error' } };
}

/**
 * A failed collection remove. Discogs's REST collection-remove endpoint has
 * been returning 500 since ~2026-05. Their GraphQL endpoint (used by the web
 * UI) still works but is gated behind Cloudflare bot-mitigation, so we can't
 * migrate to it from a PAT-authenticated server. See BOO-37. Surface an
 * actionable message.
 */
export function discogsRemoveFailure(e: unknown): DiscogsResult {
  if (e instanceof DiscogsError && e.status === 500) {
    return {
      status: 503,
      body: {
        error: 'discogs_remove_unavailable',
        message: "Discogs's remove API is currently unavailable. Remove from discogs.com, then sync.",
      },
    };
  }
  return discogsFailure(e);
}

// ----- Search --------------------------------------------------------------

interface DiscogsSearchResult {
  id: number;
  type?: string;
  title: string; // "Artist - Title"
  year?: string;
  country?: string;
  label?: string[];
  catno?: string;
  format?: string[];
  formats?: DiscogsFormat[];
  master_id?: number;
  thumb?: string;
  cover_image?: string;
}

interface DiscogsSearchResponse {
  results: DiscogsSearchResult[];
}

function parseTitle(combined: string): { artist: string; title: string } {
  const idx = combined.indexOf(' - ');
  if (idx === -1) return { artist: '', title: combined };
  return { artist: stripDisambiguation(combined.slice(0, idx)), title: combined.slice(idx + 3) };
}

function byYearAsc(a: SearchHit, b: SearchHit): number {
  if (a.year === null && b.year === null) return 0;
  if (a.year === null) return 1;
  if (b.year === null) return -1;
  return a.year - b.year;
}

function trim(r: DiscogsSearchResult): SearchHit {
  const { artist, title } = parseTitle(r.title);
  return {
    id: r.id,
    artist,
    title,
    year: r.year ? Number(r.year) || null : null,
    country: r.country ?? null,
    label: r.label?.[0] ?? null,
    catno: r.catno?.trim() || null,
    // Prefer the rich `formats[]` (carries color/weight via `text`); fall back
    // to the flattened `format` array when absent.
    format: buildFormatLabel(r.formats) ?? r.format?.join(', ') ?? null,
    masterId: r.master_id && r.master_id > 0 ? r.master_id : null,
    thumb: r.thumb ?? null,
    coverImage: r.cover_image ?? null,
  };
}

/** GET /api/discogs/search?q=: vinyl releases (no masters), oldest first. */
export async function discogsSearch(client: DiscogsClient, url: URL): Promise<DiscogsResult> {
  const q = url.searchParams.get('q')?.trim();
  if (!q) return ok({ results: [] });
  try {
    const params = new URLSearchParams({ q, type: 'release', per_page: '100' });
    const data = (await client.get(`/database/search?${params}`)) as DiscogsSearchResponse;
    const results = (data.results ?? [])
      .filter((r) => r.type !== 'master' && r.format?.includes('Vinyl'))
      .map(trim)
      .sort(byYearAsc);
    return ok({ results });
  } catch (e) {
    return discogsFailure(e);
  }
}

// ----- Release extras ------------------------------------------------------

interface ReleaseExtras {
  formatText: string | null;
  notes: string | null;
  identifiers: Identifier[];
}

// Pressing data barely changes, and the runout filter asks for every version of
// a master — often again on the next search for the same record. Caching here
// (process lifetime, oldest-out, per client) keeps those repeats off the
// Discogs rate limit.
const CACHE_MAX = 2000;
const caches = new WeakMap<DiscogsClient, Map<string, ReleaseExtras>>();

function cacheFor(client: DiscogsClient): Map<string, ReleaseExtras> {
  let cache = caches.get(client);
  if (!cache) caches.set(client, (cache = new Map()));
  return cache;
}

/** GET /api/discogs/releases/:id: a release's format text, notes and identifiers. */
export async function discogsRelease(client: DiscogsClient, id: string): Promise<DiscogsResult> {
  const cache = cacheFor(client);
  const cached = cache.get(id);
  // rateRemaining is only reported for calls that actually spent a request.
  if (cached) return ok({ ...cached, rateRemaining: null });
  try {
    const data = (await client.get(`/releases/${encodeURIComponent(id)}`)) as any;
    const formatText =
      (data.formats ?? [])
        .map((f: any) => f.text as string | undefined)
        .filter(Boolean)
        .join(', ') || null;
    const notes = typeof data.notes === 'string' ? data.notes.trim() || null : null;
    // The "Barcode and Other Identifiers" section: keep Discogs's order.
    const identifiers: Identifier[] = (data.identifiers ?? [])
      .map((i: any) => ({
        type: typeof i.type === 'string' ? i.type.trim() : '',
        value: typeof i.value === 'string' ? i.value.trim() : '',
        description:
          typeof i.description === 'string' && i.description.trim() ? i.description.trim() : null,
      }))
      .filter((i: Identifier) => i.value);
    const extras = { formatText, notes, identifiers };
    cache.set(id, extras);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    return ok({ ...extras, rateRemaining: client.rateRemaining() });
  } catch (e) {
    return discogsFailure(e);
  }
}

// ----- Release media -------------------------------------------------------

const EMPTY_MEDIA = { images: [], videos: [] };

/**
 * GET /api/sources/discogs/releases/:id/media, by the library's release id:
 * the linked Discogs release's photos and videos. Errors answer `{ message }`
 * (served through kit's error page on the desktop); a non-Discogs failure throws.
 */
export async function discogsReleaseMedia(
  client: DiscogsClient,
  db: Database,
  releaseId: string,
): Promise<DiscogsResult> {
  const link = db
    .prepare(
      `SELECT external_id FROM source_link
        WHERE entity_kind='release' AND entity_id=? AND source='discogs'`,
    )
    .get(releaseId) as { external_id: string } | undefined;

  // No Discogs link → nothing to show. Empty, not 404, so the UI just renders no section.
  if (!link) return ok(EMPTY_MEDIA);

  try {
    return ok(await fetchReleaseMedia(client, link.external_id));
  } catch (e) {
    if (e instanceof DiscogsError) {
      if (e.status === 404) return ok(EMPTY_MEDIA);
      if (e.status === 429) {
        const retryAfter = e.payload.retryAfter ?? 60;
        return {
          status: 429,
          body: { message: `Rate limited. Try again in ${retryAfter}s.` },
          headers: { 'Retry-After': String(retryAfter) },
        };
      }
      return { status: e.status >= 400 && e.status < 600 ? e.status : 502, body: { message: e.message } };
    }
    throw e;
  }
}
