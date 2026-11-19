import type { Database } from 'bun:sqlite';
import type { SyncRunRow, SyncRunSummary } from './sync_run';

/**
 * Reading sync history, apart from running syncs: the runner imports every
 * adapter and the file scanner, and Booth Cloud shows sync history with
 * neither.
 */

interface SyncRunDbRow {
  id: string;
  source: string;
  started_at: string;
  finished_at: string | null;
  summary: string | null;
  error: string | null;
}

export function parseSyncRunRow(row: SyncRunDbRow): SyncRunRow {
  return {
    id: row.id,
    source: row.source,
    started_at: row.started_at,
    finished_at: row.finished_at,
    summary: row.summary ? (JSON.parse(row.summary) as SyncRunSummary) : null,
    error: row.error,
  };
}

export function listSyncRuns(db: Database, sourceId: string, limit = 20): SyncRunRow[] {
  const rows = db
    .prepare(
      `SELECT id, source, started_at, finished_at, summary, error
         FROM sync_run
        WHERE source = ?
        ORDER BY started_at DESC
        LIMIT ?`,
    )
    .all(sourceId, limit) as SyncRunDbRow[];
  return rows.map(parseSyncRunRow);
}
