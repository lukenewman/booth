import type { Database } from 'bun:sqlite';
import type { BpmProvider, ResolvedBpm } from '$lib/bpm';
import { gridEditsFor, playingFiles } from '../grid/edits';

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

/** Pseudo-source for your fix to the track's grid, per audio file: above everything, under either setting. */
const GRID_EDIT_SOURCE = 'booth-grid';

/** Whose analysis leads: the library-wide setting (BOO-116). */
export type AnalysisSource = 'booth' | 'rekordbox';

/**
 * Which opinion wins, best first.
 *
 * Your grid edit first: it's what the deck draws and the stick carries.
 *
 * Booth's beat tracker leads by default (BOO-116): it was within 0.1 BPM of
 * rekordbox on 77% of tracks, won a blind listening test 9–1 where they
 * disagreed, and was right on the XDJ where rekordbox wasn't. rekordbox's
 * numbers have been through a DJ's hands, though, so the setting can put them
 * first for someone who corrected theirs; a track rekordbox never saw still gets
 * Booth's.
 *
 * Then the old in-app estimate (a fallback until Booth's analysis reaches a
 * track), then the Music.app tag, then a tap. Tapping is last, deliberately. It
 * exists to fill blanks — chiefly the vinyl the app can see but not analyse —
 * not to correct a beatgrid. The estimate outranks the tag because it is at
 * least consistent; tags are a mix of careful hand-entry and whatever a store
 * stamped on a purchase.
 */
function precedence(source: AnalysisSource): { provider: BpmProvider; source: string; key: string }[] {
  const booth = { provider: 'booth' as const, source: BOOTH_ANALYSIS_SOURCE, key: BPM_KEY_TAG };
  const rekordbox = { provider: 'rekordbox' as const, source: 'rekordbox', key: BPM_KEY_TAG };
  return [
    { provider: 'edit', source: GRID_EDIT_SOURCE, key: BPM_KEY_TAG },
    ...(source === 'rekordbox' ? [rekordbox, booth] : [booth, rekordbox]),
    { provider: 'analysis', source: 'local', key: BPM_KEY_ANALYZED },
    { provider: 'tag', source: 'local', key: BPM_KEY_TAG },
    { provider: 'tapped', source: BOOTH_SOURCE, key: BPM_KEY_TAG },
  ];
}

/**
 * The setting as it applies: 'rekordbox' only while rekordbox is connected, so
 * disconnecting it can't leave tracks without a BPM. Pure, so Booth Cloud can
 * import this module; the desktop server passes its settings in.
 */
export function analysisSourceFrom(settings: { BOOTH_ANALYSIS_SOURCE?: string; REKORDBOX_XML_PATH?: string }): AnalysisSource {
  return settings.BOOTH_ANALYSIS_SOURCE === 'rekordbox' && settings.REKORDBOX_XML_PATH?.trim() ? 'rekordbox' : 'booth';
}

let currentSource: AnalysisSource = 'booth';

/** Set by the desktop server at boot and when the setting changes. Booth Cloud leaves the default. */
export function setBpmSource(source: AnalysisSource): void {
  currentSource = source;
}

export function bpmSource(): AnalysisSource {
  return currentSource;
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
export function resolveBpm(facets: FacetLike[], analysisSource: AnalysisSource = currentSource): ResolvedBpm | null {
  for (const { provider, source, key } of precedence(analysisSource)) {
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
): Map<string, ResolvedBpm> {
  const out = new Map<string, ResolvedBpm>();
  if (trackIds.length === 0) return out;

  const keys = [...new Set(precedence(currentSource).map((p) => p.key))];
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

  for (const [trackId, facets] of byTrack) {
    const resolved = resolveBpm(facets);
    if (resolved) out.set(trackId, resolved);
  }
  return out;
}
