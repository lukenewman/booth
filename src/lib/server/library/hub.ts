import type { Database } from 'bun:sqlite';
import { folderStatus } from './folders';
import { statSync } from 'node:fs';
import { lastRekordboxImport } from './rekordbox';
import { importStateNow } from './rekordboxJob';
import { importRunning } from '$lib/rekordboxImport';
import { tildePath } from '../sources/local/music_library';
import { basename } from 'node:path';
import { ATTENTION_ORDER, type AttentionKind, type AttentionRow, type DropAdded, type DropRun, type DropSummary, type HubSummary, type StorageSummary } from '$lib/hub';
import { BOOTHS } from '../takeover/status';

/** What only the running process knows: the drop watcher's state and Booth's folder, with tilde paths. */
export interface HubLive {
  drop: Pick<DropSummary, 'path' | 'lastCheckedAt' | 'waiting' | 'stuck' | 'syncing'>;
  storage: Pick<StorageSummary, 'path' | 'chosen' | 'hasFiles'>;
}

interface RunIngest { ingested?: number; added?: DropAdded[]; alreadyHaveNames?: string[]; alreadyHave?: number; failed?: { path: string; error: string; zip?: string }[]; unzipped?: string[]; cleared?: string[] }

/** The ingest part of a run's summary, parsed; old runs lack `added` and `alreadyHaveNames`, which read as empty. */
function parseRun(row: { at: string; ingest: string }): DropRun & { ingested: number } {
  let ingest: RunIngest = {};
  try { ingest = JSON.parse(row.ingest) ?? {}; } catch { /* an unreadable summary reads as nothing happened */ }
  return {
    at: row.at,
    ingested: ingest.ingested ?? 0,
    added: Array.isArray(ingest.added) ? ingest.added : [],
    alreadyHave: Array.isArray(ingest.alreadyHaveNames) ? ingest.alreadyHaveNames : [],
    // A track from a zip is named with its zip; a zip that couldn't be unpacked is its own name.
    failed: (Array.isArray(ingest.failed) ? ingest.failed : []).map((f) => ({ name: f.zip && f.zip !== basename(f.path) ? `${f.zip} › ${basename(f.path)}` : basename(f.path), error: f.error })),
    unzipped: Array.isArray(ingest.unzipped) ? ingest.unzipped : [],
    cleared: Array.isArray(ingest.cleared) ? ingest.cleared : [],
  };
}

const RUN_AT = `COALESCE(finished_at, started_at) AS at, json_extract(summary, '$.ingest') AS ingest`;

/** The newest local import, and the last five local runs with drop activity, each found in SQL so a poll reads a handful of rows. */
function dropRuns(db: Database): { runs: DropRun[]; lastImport: DropSummary['lastImport'] } {
  const imported = db
    .prepare(`SELECT ${RUN_AT} FROM sync_run WHERE source = 'local' AND json_extract(summary, '$.ingest.ingested') > 0 ORDER BY started_at DESC LIMIT 1`)
    .get() as { at: string; ingest: string } | null;
  const lastImport = imported ? { at: imported.at, added: parseRun(imported).added } : null;
  const rows = db
    .prepare(
      `SELECT ${RUN_AT} FROM sync_run WHERE source = 'local' AND (
         json_extract(summary, '$.ingest.ingested') > 0
         OR json_extract(summary, '$.ingest.alreadyHave') > 0
         OR json_array_length(json_extract(summary, '$.ingest.failed')) > 0
       ) ORDER BY started_at DESC LIMIT 5`,
    )
    .all() as { at: string; ingest: string }[];
  const runs = rows.map((r) => {
    const { ingested: _ingested, ...run } = parseRun(r);
    return run;
  });
  return { runs, lastImport };
}

const count = (db: Database, sql: string, ...params: string[]): number => (db.prepare(sql).get(...params) as { n: number }).n;

/** The same last import the rekordbox panel shows, so the two agree (before the first import on request, the last sync that read the export). */
export function rekordboxImportedAt(db: Database): string | null {
  const last = lastRekordboxImport(db);
  return last && !('error' in last) ? last.at : null;
}

function madeAt(path: string | null): string | null {
  try { return path ? statSync(path).mtime.toISOString() : null; } catch { return null; }
}

function rekordboxImportNow(db: Database): HubSummary['sources']['rekordboxImport'] {
  const state = importStateNow(db);
  return importRunning(state) ? 'importing' : state.phase === 'failed' ? 'failed' : null;
}

/** Open findings per kind. Duplicates and failed takeovers count per finding; missing and unsupported per distinct file (a file can sit in two findings). */
export function openAttention(db: Database): Map<AttentionKind, number> {
  const perFinding = db.prepare(`SELECT kind, COUNT(*) AS n FROM finding WHERE state = 'open' AND kind IN ('duplicate', 'takeover') GROUP BY kind`).all() as { kind: AttentionKind; n: number }[];
  const perFile = db
    .prepare(`SELECT f.kind, COUNT(DISTINCT j.value) AS n FROM finding f, json_each(f.file_ids) j WHERE f.state = 'open' AND f.kind IN ('missing', 'unsupported') GROUP BY f.kind`)
    .all() as { kind: AttentionKind; n: number }[];
  return new Map([...perFinding, ...perFile].map((r) => [r.kind, r.n]));
}

/** What the Your library page needs that no other endpoint answers: which sources are connected, open findings per kind, how far moving files has got. */
export function libraryHub(
  db: Database,
  settings: { itunesXml: string | null; rekordboxXml: string | null; discogs: boolean; bandcampUser: string | null },
  live: HubLive,
): HubSummary {
  const synced = (source: string) => (db.prepare(`SELECT last_synced_at AS at FROM source_state WHERE source = ?`).get(source) as { at: string | null } | null)?.at ?? null;
  const folders = folderStatus(db).map((f) => ({ id: f.id, path: tildePath(f.path), online: f.online }));
  const appleMusic = !!settings.itunesXml;
  const rekordbox = !!settings.rekordboxXml;
  const bandcamp = !!settings.bandcampUser;

  const byKind = openAttention(db);
  const attention: AttentionRow[] = ATTENTION_ORDER.filter((k) => (byKind.get(k) ?? 0) > 0).map((k) => ({ kind: k, count: byKind.get(k)! }));

  const localTracks = `FROM track t JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id`;
  const files = {
    releases: count(db, `SELECT COUNT(DISTINCT t.release_id) AS n ${localTracks} WHERE t.release_id IS NOT NULL`),
    managed: count(db, `SELECT COUNT(DISTINCT t.release_id) AS n ${localTracks} JOIN audio_file c ON c.id = sl.external_id WHERE t.release_id IS NOT NULL AND ${BOOTHS}`),
    handedOver: count(db, `SELECT COUNT(DISTINCT unit) AS n FROM handover_file WHERE place = 'kept' AND complete = 1 AND unit NOT LIKE 'track:%'`),
    keptOriginals: count(db, `SELECT COUNT(*) AS n FROM handover_file WHERE place = 'kept'`),
  };

  const { runs, lastImport } = dropRuns(db);
  // Releases with a track on a file Booth owns, whether a copy of something or dropped in.
  const boothReleases = count(db, `SELECT COUNT(DISTINCT t.release_id) AS n ${localTracks} JOIN audio_file c ON c.id = sl.external_id WHERE t.release_id IS NOT NULL AND c.ownership = 'booth' AND c.present = 1`);
  const bytes = count(db, `SELECT COALESCE(SUM(size), 0) AS n FROM audio_file WHERE ownership = 'booth' AND present = 1`);

  return {
    sources: {
      appleMusic,
      rekordbox,
      discogs: { connected: settings.discogs, lastSyncedAt: synced('discogs') },
      bandcamp,
      folders,
      localLastSyncedAt: synced('local'),
      rekordboxImportedAt: synced('rekordbox') ?? rekordboxImportedAt(db),
      rekordboxExportedAt: madeAt(settings.rekordboxXml),
      rekordboxImport: rekordboxImportNow(db),
      anyConnected: appleMusic || rekordbox || bandcamp || settings.discogs || folders.length > 0,
    },
    attention,
    files,
    drop: { ...live.drop, lastImport, recent: runs },
    storage: { ...live.storage, releases: boothReleases, bytes },
    hasLibrary: count(db, `SELECT (EXISTS (SELECT 1 FROM release) OR EXISTS (SELECT 1 FROM track)) AS n`) > 0,
  };
}
