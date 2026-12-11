import type { Database } from 'bun:sqlite';
import type { BpmProvider, ResolvedBpm } from '$lib/bpm';
import { inBpmRange, type BpmRange } from '$lib/bpmFilter';
import { gridEditsFor, playingFiles } from '../grid/edits';
import { rekordboxGridTracks } from '../grid/rekordboxChoice';

export type { BpmProvider, ResolvedBpm };

/**
 * BPM is multi-source: several adapters can each hold an opinion about the same
 * track and they disagree often enough that "last writer wins" is not good
 * enough. Facets store every opinion; this module picks the one to show.
 *
 * Both local-source providers live under source='local' but on different keys.
 * Giving analysis its own pseudo-source would have been the other option, but a
 * source id is user-visible — it shows up in the source grid and the source
 * filter — and "analysis" is not a place a track came from.
 */

/** Facet key holding the BPM a Music.app library export carried. */
export const BPM_KEY_TAG = 'bpm';
/** Facet key holding a BPM this app computed from the audio itself. */
export const BPM_KEY_ANALYZED = 'bpmAnalyzed';

/**
 * Pseudo-source for the user's own tapped reading.
 *
 * A tap lives in a column on `track`, not in source_facets — it is the user's
 * judgment, like a star, and sync must never touch it. It is presented to the
 * resolver as a facet row anyway so the precedence list stays one array over
 * one shape; nothing writes this source id to the database, and unlike a real
 * source it never reaches the source grid or the source filter.
 */
const BOOTH_SOURCE = 'booth';

/** Pseudo-source for Booth's own analysis (file_analysis), presented to the resolver as a facet row. */
const BOOTH_ANALYSIS_SOURCE = 'booth-analysis';

/** Pseudo-source for your fix to the track's grid, per audio file: above everything. */
const GRID_EDIT_SOURCE = 'booth-grid';

/**
 * Which opinion wins, best first.
 *
 * Your grid edit first: it's what the deck draws and the stick carries.
 *
 * Booth's beat tracker leads by default (BOO-116, BOO-146): it was within 0.1
 * BPM of rekordbox on 77% of tracks, won a blind listening test 9–1 where they
 * disagreed, and was right on the XDJ where rekordbox wasn't. rekordbox leads
 * only on a track the last rekordbox import's choices put its grid on (every
 * analysed track with "Import beat grids", or a track it gave cues with the
 * cues sub-option), because the tempo shown should be the grid's that plays. A
 * track rekordbox never saw still gets Booth's.
 *
 * Then the old in-app estimate (a fallback until Booth's analysis reaches a
 * track), then the Music.app tag, then a tap. Tapping is last, deliberately. It
 * exists to fill blanks — chiefly the vinyl the app can see but not analyse —
 * not to correct a beatgrid. The estimate outranks the tag because it is at
 * least consistent; tags are a mix of careful hand-entry and whatever a store
 * stamped on a purchase.
 */
function precedence(rekordboxLeads: boolean): { provider: BpmProvider; source: string; key: string }[] {
  const booth = { provider: 'booth' as const, source: BOOTH_ANALYSIS_SOURCE, key: BPM_KEY_TAG };
  const rekordbox = { provider: 'rekordbox' as const, source: 'rekordbox', key: BPM_KEY_TAG };
  return [
    { provider: 'edit', source: GRID_EDIT_SOURCE, key: BPM_KEY_TAG },
    ...(rekordboxLeads ? [rekordbox, booth] : [booth, rekordbox]),
    { provider: 'analysis', source: 'local', key: BPM_KEY_ANALYZED },
    { provider: 'tag', source: 'local', key: BPM_KEY_TAG },
    { provider: 'tapped', source: BOOTH_SOURCE, key: BPM_KEY_TAG },
  ];
}

/**
 * Present a tapped BPM as a facet row, so callers holding a track row can feed
 * it to `resolveBpm` without the resolver learning about columns.
 */
export function tappedBpmFacets(tappedBpm: number | null | undefined): FacetLike[] {
  return tappedBpm == null ? [] : [{ source: BOOTH_SOURCE, key: BPM_KEY_TAG, value: String(tappedBpm) }];
}

interface FacetLike {
  source: string;
  key: string;
  value: string;
}

/** Parse a stored facet value. Rejects junk and implausible tempi rather than rendering them. */
function parseBpm(raw: string): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  // Values outside this range are data errors, not slow or fast songs. Music.app
  // will happily store a 0 for "not set", and 0 renders as a real reading.
  if (n < 20 || n > 400) return null;
  return n;
}

/** Pick the winning BPM from one track's facet rows. */
export function resolveBpm(facets: FacetLike[], rekordboxLeads = false): ResolvedBpm | null {
  for (const { provider, source, key } of precedence(rekordboxLeads)) {
    const hit = facets.find((f) => f.source === source && f.key === key);
    if (!hit) continue;
    const value = parseBpm(hit.value);
    if (value !== null) return { value, provider };
  }
  return null;
}

/**
 * Resolve BPM for many tracks in one query. Callers page through tracks, so this
 * follows the same shape as the source-link batching next to it: one round trip
 * for the whole page rather than a query per row.
 */
export function resolveBpmForTracks(
  db: Database,
  trackIds: string[],
  /** followChoices false: as if rekordbox's grid were in use nowhere (a file's tag, which mustn't change when the import choices do). */
  opts: { followChoices?: boolean } = {},
): Map<string, ResolvedBpm> {
  const out = new Map<string, ResolvedBpm>();
  if (trackIds.length === 0) return out;

  const keys = [...new Set(precedence(false).map((p) => p.key))];
  const rows = db
    .prepare(
      `SELECT entity_id, source, key, value
         FROM source_facets
        WHERE entity_kind='track'
          AND key IN (${keys.map(() => '?').join(',')})
          AND entity_id IN (${trackIds.map(() => '?').join(',')})`,
    )
    .all(...keys, ...trackIds) as (FacetLike & { entity_id: string })[];

  const byTrack = new Map<string, FacetLike[]>();
  for (const r of rows) {
    const list = byTrack.get(r.entity_id) ?? [];
    list.push(r);
    byTrack.set(r.entity_id, list);
  }

  // Taps live on the track row rather than in facets, so they need their own
  // pass — still one round trip, matching the batching this function exists for.
  const tapped = db
    .prepare(
      `SELECT id, tapped_bpm FROM track
        WHERE tapped_bpm IS NOT NULL AND id IN (${trackIds.map(() => '?').join(',')})`,
    )
    .all(...trackIds) as { id: string; tapped_bpm: number }[];
  for (const t of tapped) {
    const list = byTrack.get(t.id) ?? [];
    list.push(...tappedBpmFacets(t.tapped_bpm));
    byTrack.set(t.id, list);
  }

  // Booth's analysis and your grid edit, through the file each track plays (the
  // deck's file). Guarded: a Booth Cloud snapshot from an older desktop has no
  // analysis table.
  const push = (trackId: string, source: string, value: number) => {
    const list = byTrack.get(trackId) ?? [];
    list.push({ source, key: BPM_KEY_TAG, value: String(value) });
    byTrack.set(trackId, list);
  };
  const files = playingFiles(db, trackIds);
  const byFile = new Map<string, string[]>(); // file id → track ids (one file can back several tracks)
  for (const [t, f] of files) byFile.set(f.id, [...(byFile.get(f.id) ?? []), t]);
  try {
    const ids = [...byFile.keys()];
    if (ids.length) {
      const analysed = db
        .prepare(`SELECT file_id, bpm FROM file_analysis WHERE status = 'ok' AND bpm IS NOT NULL AND file_id IN (${ids.map(() => '?').join(',')})`)
        .all(...ids) as { file_id: string; bpm: number }[];
      for (const a of analysed) for (const t of byFile.get(a.file_id) ?? []) push(t, BOOTH_ANALYSIS_SOURCE, a.bpm);
    }
  } catch {
    // No analysis table: the other opinions stand.
  }
  for (const [fileId, e] of gridEditsFor(db, [...files.values()])) for (const t of byFile.get(fileId) ?? []) push(t, GRID_EDIT_SOURCE, e.tempoCenti / 100);

  const leads = opts.followChoices === false ? new Set<string>() : rekordboxGridTracks(db, trackIds);
  for (const [trackId, facets] of byTrack) {
    const resolved = resolveBpm(facets, leads.has(trackId));
    if (resolved) out.set(trackId, resolved);
  }
  return out;
}

/**
 * Every track whose resolved BPM falls in the range. Tempo is resolved in code
 * across several providers, not stored where SQL can filter it, so this
 * resolves the whole library and filters here: about 30 ms for 6,000 tracks
 * (measured 2026-12-11), cheap enough to do on every filtered read rather than
 * keep a materialised copy in step with every provider.
 */
export function trackIdsInBpmRange(db: Database, range: BpmRange): string[] {
  const ids = (db.prepare(`SELECT id FROM track`).all() as { id: string }[]).map((r) => r.id);
  const out: string[] = [];
  for (const [id, r] of resolveBpmForTracks(db, ids)) if (inBpmRange(r.value, range)) out.push(id);
  return out;
}

/**
 * WHERE fragment for a BPM range over a track id column, or a release id
 * column with `of: 'release'` (a release matches when any of its tracks does).
 */
export function bpmWhere(
  db: Database,
  col: string,
  range: BpmRange | undefined,
  of: 'track' | 'release' = 'track',
): { where: string[]; params: string[] } {
  if (!range) return { where: [], params: [] };
  const ids = JSON.stringify(trackIdsInBpmRange(db, range));
  const inner = `SELECT value FROM json_each(?)`;
  return {
    where: [of === 'track' ? `${col} IN (${inner})` : `${col} IN (SELECT release_id FROM track WHERE id IN (${inner}))`],
    params: [ids],
  };
}
