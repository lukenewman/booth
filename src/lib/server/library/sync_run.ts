import type { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { env } from '$lib/server/env';
import { restoreInProgress } from '../cloudBackup/newMac';

const dataDir = () => dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db'));
import { ulid } from 'ulid';
import { runMigrations } from '../db/migrate';
import { withLibraryLock } from './lock';
import { prepareLiveRead } from '../sources/local/music_live';
import { parseSyncRunRow } from './sync_history';
import { collate, type CollateSummary } from './collate';
import type { FileScanSummary } from './fileList';
import { refreshFindings, type FindingsSummary } from './findings';
import type { RekordboxImportSummary } from './rekordbox';
import { relinkMissing, type RelinkSummary } from './relink';
import { resolveGenres } from '../genres/resolve';
import { assignStyleColors } from '../genres/colors';
import { backfillArtwork } from './artworkBackfill';
import { artworkDeps } from './artworkSources';
import { refreshBandcamp, fetchPendingPages, type BandcampSummary } from '../genres/bandcampSync';
import { bandcampUsername } from '../genres/bandcamp_env';
import { getSource } from '../sources/registry';
import { NotImplementedError, type IngestReport, type SyncInput } from '../sources/types';
import { hydrateDiscogsTracks, pruneDiscogsTracks } from '../sources/discogs/hydrateDiscogsTracks';
import { resolvedRecordingsRoot } from '../recording/env';
import {
  hasFfmpeg,
  isAnalysisRunning,
  pendingAnalysis,
  startBackgroundAnalysis,
  type AnalysisCounts,
} from '../analysis/run';
import { analysisScope, kickAnalysisQueue } from '../analysis/queue';
import { restoreDeckFromTags } from '../grid/restore';

export { listSyncRuns } from './sync_history';

/**
 * What lands in `sync_run.summary`: the collate counts plus, for file-backed
 * adapters, the provenance of the input and whether it was unchanged since the
 * previous run.
 */
export type SyncRunSummary = CollateSummary & {
  input?: SyncInput;
  /**
   * True when this run parsed an input file byte-identical in mtime to the
   * previous run's. The run still succeeded — it just cannot have imported
   * anything new, which is otherwise indistinguishable from a clean no-op.
   */
  stale?: boolean;
  /**
   * Tempo analysis for tracks this run left without a BPM. Absent when there
   * was nothing to analyse, so an ordinary no-op run stays uncluttered.
   *
   * `running` is replaced with `done` by the background pass after the run row
   * has already been marked finished. The row's timestamps therefore predate
   * its final text — accepted deliberately, because the alternative is either
   * never reporting the outcome or giving analysis its own history rows.
   */
  analysis?: AnalysisState;
  /**
   * Drop-folder activity, present only when the inbox had something in it or
   * the library tree holds ingested files. Absent on an ordinary run so a
   * no-op summary stays uncluttered, which is the same rule `analysis` follows.
   */
  ingest?: IngestReport;
  /** What the file list did this run (local source only). */
  files?: FileScanSummary;
  /** Needs-attention findings after this run (local source only). */
  findings?: FindingsSummary;
  /** Folder sources this run walked (local source, when any are set up). */
  folders?: { root: string; files: number; online: boolean }[];
  /** rekordbox's collection export: read by local syncs before imports were on request (BOO-146); older runs still carry it. */
  rekordbox?: RekordboxImportSummary | { path: string; error: string };
  /**
   * Playlist entries / crate records re-attached by name after this run.
   * Absent when nothing was re-linked, like `analysis` and `ingest`.
   */
  playlistsRelinked?: RelinkSummary;
  /** Releases with and without a resolved genre after this run. */
  genres?: { tagged: number; untagged: number };
  /** Bandcamp purchases refreshed and matched (local source, when connected). */
  bandcamp?: BandcampSummary;
};

export type AnalysisState =
  /** ffmpeg is not installed, so these tracks cannot be analysed at all. */
  | { state: 'unavailable'; pending: number }
  | { state: 'running'; pending: number }
  | ({ state: 'done' } & AnalysisCounts);

export interface SyncRunRow {
  id: string;
  source: string;
  started_at: string;
  finished_at: string | null;
  summary: SyncRunSummary | null;
  error: string | null;
}

// On globalThis so a dev reload of this module still sees runs started by the
// previous copy; otherwise every reload's boot sync stacks a second run.
const g = globalThis as typeof globalThis & { __boothSyncInFlight?: Map<string, Promise<SyncRunRow>> };
const inFlight = (g.__boothSyncInFlight ??= new Map<string, Promise<SyncRunRow>>());

/**
 * Run one source's sync end-to-end (adapter.sync → collate) and log the
 * outcome to sync_run. Returns the run row. NotImplementedError is rethrown
 * so the caller can map it to HTTP 501.
 *
 * One run per source at a time: a call while that source is syncing joins
 * the run in progress. The boot sync, the scheduler and the sync button each
 * start runs independently, and connecting the Music library set off two at
 * once (the setup screen's import, plus the boot sync the path newly allowed).
 */
export class SyncPausedError extends Error {
  constructor() {
    super('Restoring from Booth Cloud; syncing resumes when it’s done.');
    this.name = 'SyncPausedError';
  }
}

/** The run in progress for a source, if any, started by anything (boot, scheduler, button, drop watcher). Read-only. */
export function syncInFlight(sourceId: string): Promise<unknown> | undefined {
  return inFlight.get(sourceId);
}

/** No local sync has ever worked: this one is the first import, maybe cut short by quitting. */
const neverFinished = (db: Database) =>
  !db.prepare(`SELECT 1 FROM sync_run WHERE source = 'local' AND finished_at IS NOT NULL AND error IS NULL LIMIT 1`).get();

export function runSync(db: Database, sourceId: string): Promise<SyncRunRow> {
  // While a new-Mac restore brings files back, a sync would find them all gone (BOO-126).
  if (restoreInProgress(dataDir())) return Promise.reject(new SyncPausedError());
  const running = inFlight.get(sourceId);
  if (running) return running;
  // A local sync and a takeover's switch take turns (see library/lock.ts).
  const start = () => runSyncNow(db, sourceId);
  // Reading the Music library live can take minutes when cold: done before the lock, not under it.
  const run = (sourceId === 'local' ? prepareLiveRead({ firstImport: neverFinished(db) }).then(() => withLibraryLock(start)) : start()).finally(() => inFlight.delete(sourceId));
  inFlight.set(sourceId, run);
  return run;
}

async function runSyncNow(db: Database, sourceId: string): Promise<SyncRunRow> {
  // Migrations normally run when the database opens. Under `bun dev` the
  // sync code is hot-reloaded without reopening it, so code needing a new
  // table failed every sync until a restart (2026-11-03: "no such table:
  // folder_source"). Cheap when there's nothing to apply.
  runMigrations(db);
  const source = getSource(sourceId);
  if (!source) throw new Error(`unknown source: ${sourceId}`);

  const id = ulid();
  db.prepare(`INSERT INTO sync_run (id, source) VALUES (?, ?)`).run(id, sourceId);

  try {
    const result = await source.sync();
    const summary: SyncRunSummary = collate(db, sourceId, result, {
      recordingsRoot: resolvedRecordingsRoot(),
    });

    // Flag a run whose input file hasn't been rewritten since the previous run.
    // Without this an adapter re-parsing a frozen export reports the same clean
    // counts forever, which reads as a healthy sync (see the Apple-Music XML
    // going stale for three months, 2026-05 → 2026-08).
    if (result.ingest && (result.ingest.tracked > 0 || result.ingest.waiting > 0 || result.ingest.failed.length > 0 || (result.ingest.alreadyHave ?? 0) > 0)) {
      summary.ingest = result.ingest;
    }
    if (result.files) summary.files = result.files;
    if (result.folders) summary.folders = result.folders;
    // After collate, so a file the user excluded has already lost its track.
    if (result.fileIds) summary.findings = refreshFindings(db, id, result.fileIds, { leaveAlone: result.offlineFileIds });

    // Grid edits and cues kept in managed files come back into a library that lost them (a rebuild from the files).
    if (sourceId === 'local') {
      const restored = restoreDeckFromTags(db);
      if (restored) console.log(`[deck] restored grid edits and cues for ${restored} file${restored === 1 ? '' : 's'} from their tags`);
    }

    if (result.input) {
      summary.input = result.input;
      const previous = previousInput(db, sourceId, id);
      if (previous && previous.mtime === result.input.mtime) summary.stale = true;
    }

    // After collating Discogs releases, fetch tracklists for any that don't
    // have track rows yet.  Results are folded into the summary so the
    // sync_run row reflects the full work done this run.
    if (sourceId === 'discogs') {
      summary.tracksDeleted += pruneDiscogsTracks(db);
      const hydration = await hydrateDiscogsTracks(db);
      summary.tracksUpserted += hydration.tracksAdded;
      summary.rowsIn += hydration.tracksAdded;
    }

    // Refresh query-planner statistics now that this run has changed the data.
    // Without stats SQLite mis-plans the correlated EXISTS subqueries behind the
    // source-filtered artist list (driving from source_link instead of the
    // artist's releases/tracks), turning a ~1ms query into ~500ms. ANALYZE is
    // <10ms on this DB and sync is exactly when the row counts shift.
    // A moved or renamed file comes back as a new track row within this run;
    // re-attach any playlist entries that lost theirs (see relink.ts).
    const relinked = relinkMissing(db);
    if (relinked.tracks || relinked.releases) summary.playlistsRelinked = relinked;

    // Every source can change a release's genre evidence; the resolved table
    // is what filters and pills read, so it is rebuilt after any sync.
    // Bandcamp rides the local sync: the purchases list is one request, so it
    // is refreshed and re-matched here; the per-album page fetches run behind
    // the sync like tempo analysis, because a first run is ~1,000 pages at one
    // every two seconds.
    const bcUser = sourceId === 'local' ? bandcampUsername() : null;
    if (bcUser) summary.bandcamp = await refreshBandcamp(db, bcUser);

    summary.genres = resolveGenres(db);
    assignStyleColors(db);

    // Covers for releases whose files have none (iTunes Store and Bandcamp
    // purchases), behind the sync: one lookup per album, cached forever.
    if (sourceId === 'local' && !artworkPass) {
      artworkPass = backfillArtwork(db, artworkDeps())
        .then((r) => { if (r.apple || r.bandcamp) console.log('[artwork]', r); })
        .catch((e) => console.warn('[artwork] backfill failed:', e))
        .finally(() => { artworkPass = null; });
    }

    if (summary.bandcamp && !('error' in summary.bandcamp) && summary.bandcamp.pagesPending) {
      void fetchPendingPages(db, { onResolved: () => assignStyleColors(db) })
        .then((r) => console.log('[bandcamp] pages', r))
        .catch((e) => console.warn('[bandcamp] page fetch failed:', e));
    }

    db.exec('ANALYZE');

    // Tempo analysis runs *behind* the sync: a run that ingests a few hundred
    // tracks would otherwise sit there for half a minute finishing something
    // nobody is waiting on. The ffmpeg check is cached and costs ~10ms, so
    // whether it can run at all is decided here and lands on the row
    // immediately rather than surfacing later.
    // Only with the whole library switched on (BOO-181): otherwise connecting a
    // library would have ffmpeg decode every file in it on its own.
    const candidates = analysisScope() === 'library' ? pendingAnalysis(db) : [];
    if (candidates.length > 0) {
      if (!(await hasFfmpeg())) {
        summary.analysis = { state: 'unavailable', pending: candidates.length };
      } else if (!isAnalysisRunning()) {
        summary.analysis = { state: 'running', pending: candidates.length };
      }
      // Otherwise a pass is already in flight and will cover these tracks. It
      // reports against the run that started it, so this row claims nothing —
      // the field is decided *before* the write, because a row that says
      // "analysing…" with no pass of its own has no callback coming to correct
      // it and stays that way forever.
    }

    db.prepare(
      `UPDATE sync_run
          SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              summary     = ?
        WHERE id = ?`,
    ).run(JSON.stringify(summary), id);

    // New and changed files join Booth's analysis queue (a no-op until it's started).
    kickAnalysisQueue();

    // Started after the row is written, so the completion callback cannot race
    // the initial write and lose its own result. Nothing has awaited since the
    // isAnalysisRunning() check above, so this cannot lose the race for the
    // guard either — but if it somehow does, clear the claim rather than
    // stranding the row.
    if (summary.analysis?.state === 'running') {
      const started = startBackgroundAnalysis(db, candidates, (counts) =>
        recordAnalysisOutcome(db, id, counts),
      );
      if (!started) {
        delete summary.analysis;
        db.prepare(`UPDATE sync_run SET summary = ? WHERE id = ?`).run(
          JSON.stringify(summary),
          id,
        );
      }
    }

    return loadSyncRun(db, id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!(err instanceof NotImplementedError)) console.warn(`[sync] ${sourceId} failed:`, err);
    db.prepare(
      `UPDATE sync_run
          SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              error       = ?
        WHERE id = ?`,
    ).run(message, id);
    if (err instanceof NotImplementedError) throw err;
    throw err;
  }
}

let artworkPass: Promise<void> | null = null;

/**
 * Wait, up to a limit, for the cover pass behind a sync. The client reloads its
 * list the moment a sync returns, so a cover landing a second later stays blank
 * until the next reload. A first run can take minutes, hence the limit.
 */
export async function artworkSettled(limitMs: number): Promise<void> {
  if (artworkPass) await Promise.race([artworkPass, Bun.sleep(limitMs)]);
}

/**
 * Fold the finished pass's counts into a run row that is already marked done.
 * Re-reads the stored summary rather than reusing the in-memory object, because
 * minutes may have passed and this must not clobber anything written since.
 */
function recordAnalysisOutcome(db: Database, runId: string, counts: AnalysisCounts): void {
  const row = db.prepare(`SELECT summary FROM sync_run WHERE id = ?`).get(runId) as
    | { summary: string | null }
    | undefined;
  if (!row?.summary) return;

  let summary: SyncRunSummary;
  try {
    summary = JSON.parse(row.summary) as SyncRunSummary;
  } catch {
    return;
  }
  summary.analysis = { state: 'done', ...counts };
  db.prepare(`UPDATE sync_run SET summary = ? WHERE id = ?`).run(JSON.stringify(summary), runId);
}

/**
 * The input provenance recorded by the most recent prior run of this source
 * that got far enough to write a summary. Excludes `exceptId` so the in-flight
 * run doesn't compare against itself.
 */
function previousInput(db: Database, sourceId: string, exceptId: string): SyncInput | null {
  const row = db
    .prepare(
      `SELECT json_extract(summary, '$.input') AS input
         FROM sync_run
        WHERE source = ? AND id <> ? AND summary IS NOT NULL
        ORDER BY started_at DESC
        LIMIT 1`,
    )
    .get(sourceId, exceptId) as { input: string | null } | undefined;
  if (!row?.input) return null;
  return JSON.parse(row.input) as SyncInput;
}

function loadSyncRun(db: Database, id: string): SyncRunRow {
  const row = db
    .prepare(
      `SELECT id, source, started_at, finished_at, summary, error
         FROM sync_run WHERE id = ?`,
    )
    .get(id) as {
      id: string;
      source: string;
      started_at: string;
      finished_at: string | null;
      summary: string | null;
      error: string | null;
    };
  return parseSyncRunRow(row);
}

/**
 * Wait for `running` (if any) to settle, however it ends, then start a run.
 * A change that must be picked up by a sync can't join one already under way:
 * that run read its inputs before the change was made.
 */
export async function joinThenRun<T>(running: Promise<unknown> | undefined, start: () => Promise<T>): Promise<T> {
  if (running) await running.catch(() => {});
  return start();
}

/** A sync that starts after now: waits out one in progress rather than joining it. */
export function runFreshSync(db: Database, sourceId: string): Promise<SyncRunRow> {
  return joinThenRun(inFlight.get(sourceId), () => runSync(db, sourceId));
}

/**
 * Resolves once the source's sync in progress (if any) has finished, however
 * it ends. A playlist import waits on this: mid-run, the first iTunes import
 * can still unhook tracks it re-attaches at the end (BOO-246).
 */
export async function syncSettled(sourceId: string): Promise<void> {
  await inFlight.get(sourceId)?.catch(() => {});
}
