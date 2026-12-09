import type { Database } from 'bun:sqlite';
import { flushOwnedWritesLive } from '../library/ownedWritesLive';
import { existsSync, statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { env, setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { audioFingerprint } from '../library/fingerprint';
import { listFolderSources } from '../library/folders';
import { readTags } from '../library/tags';
import { writeTags } from '../library/tag_writer';
import { BoothFolderError, checkBoothFolder, prepareBoothFolder } from '../library/boothFolder';
import { listDestinations } from '../backup/library';
import { listAudioFiles } from '../sources/local/ingest';
import { resolvedInboxRoot, resolvedLibraryRoot } from '../sources/local/ingest_env';
import { createTakeoverRun, runTakeover, type TakeoverDeps, type TakeoverRunResult } from './engine';
import { musicAppMediaFolder, resumableRun } from './status';

/**
 * The server's takeovers: one run at a time, in the background, with the real
 * tag writer and fingerprints. A run the server was in the middle of when it
 * stopped carries on when it starts again. State lives on globalThis so a dev
 * reload still sees (and can stop) the run in flight.
 */
type RunnerState = { running: Promise<TakeoverRunResult> | null; stopRequested: boolean; resumed: boolean };
const g = globalThis as typeof globalThis & { __boothTakeover?: RunnerState };
const state: RunnerState = (g.__boothTakeover ??= { running: null, stopRequested: false, resumed: false });

export const DEFAULT_BOOTH_FOLDER = join(homedir(), 'Music', 'Booth', 'Library');

export function realTakeoverDeps(): TakeoverDeps {
  return {
    writeTags, readTags, fingerprint: audioFingerprint,
    freeBytes: (dir) => { const s = statfsSync(dir); return Number(s.bavail) * Number(s.bsize); },
  };
}

/**
 * Booth's folder: where it is, whether the user chose it, whether it holds files
 * yet, and what the first takeover offers (a test build suggests one inside its
 * own data folder, so accepting it never touches the real ~/Music/Booth).
 */
export function boothFolder(): { path: string; chosen: boolean; hasFiles: boolean; suggested: string } {
  const path = resolvedLibraryRoot();
  return {
    path, chosen: !!env.BOOTH_LIBRARY_PATH, hasFiles: existsSync(path) && listAudioFiles(path, { skip: [resolvedInboxRoot()] }).length > 0,
    suggested: env.BOOTH_SUGGESTED_LIBRARY_PATH || DEFAULT_BOOTH_FOLDER,
  };
}

/** Choose Booth's folder (asked at the first takeover). Saved as a setting; created if needed by the first run. */
export function chooseBoothFolder(db: Database, path: string): string {
  if (state.running) throw new BoothFolderError('Booth is copying releases. Stop it before changing Booth’s folder.');
  const home = homedir();
  if (path === home || home.startsWith(path.replace(/\/+$/, '') + '/')) throw new BoothFolderError('That’s your whole home folder. Pick a folder of its own.');
  const media = musicAppMediaFolder(db);
  const chosen = checkBoothFolder(path, {
    current: boothFolder(),
    forbidden: [
      ...(media ? [{ path: media, why: 'Music.app’s media folder' }] : []),
      ...listFolderSources(db).map((f) => ({ path: f.path, why: 'a folder Booth reads music from' })),
      ...listDestinations(db).filter((d) => d.kind === 'folder').map((d) => ({ path: d.path, why: 'a backup folder' })),
      { path: resolvedInboxRoot(), why: 'Booth’s drop folder' },
    ],
  });
  if (chosen !== resolve(resolvedLibraryRoot())) prepareBoothFolder(chosen);
  writeSetting('BOOTH_LIBRARY_PATH', chosen);
  setEnv('BOOTH_LIBRARY_PATH', chosen);
  return chosen;
}

export function isTakeoverRunning(): boolean {
  return state.running !== null;
}

function launch(db: Database, runId: string): void {
  state.stopRequested = false;
  state.running = runTakeover(db, realTakeoverDeps(), runId, { root: resolvedLibraryRoot(), shouldStop: () => state.stopRequested })
    .then((r) => { console.log(`[takeover] ${r.state}: ${r.done} taken over, ${r.failed} couldn’t be${r.error ? ` — ${r.error}` : ''}`); return r; })
    .catch((e) => { console.warn('[takeover] run failed:', e); throw e; })
    // Edits made while copying were queued for the copies: write them now.
    .finally(() => { state.running = null; void flushOwnedWritesLive(db); });
  state.running.catch(() => {});
}

/** Start taking over `releaseIds`. Returns null when a run is already going. */
export function startTakeover(db: Database, releaseIds: string[], opts: { sample?: boolean } = {}): string | null {
  resumeOnce(db);
  if (state.running) return null;
  const runId = createTakeoverRun(db, releaseIds, opts);
  // Releases by id; loose tracks by their `track:<id>` unit.
  const releases = releaseIds.filter((u) => !u.startsWith('track:'));
  const tracks = releaseIds.filter((u) => u.startsWith('track:')).map((u) => u.slice('track:'.length));
  const ph = (xs: string[]) => xs.map(() => '?').join(',') || 'NULL';
  const bytes = (db
    .prepare(
      `SELECT COALESCE(SUM(f.size), 0) AS n FROM track t
         JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
         JOIN audio_file f ON f.id = sl.external_id
        WHERE (t.release_id IN (${ph(releases)}) OR t.id IN (${ph(tracks)})) AND f.copy_of IS NULL AND f.ownership = 'in_place'`,
    )
    .get(...releases, ...tracks) as { n: number }).n;
  db.prepare(`UPDATE takeover_run SET bytes_total = ? WHERE id = ?`).run(bytes, runId);
  launch(db, runId);
  return runId;
}

/** Once per server: a run left running by the last process carries on. */
export function resumeOnce(db: Database): void {
  if (state.resumed) return;
  state.resumed = true;
  if (state.running) return;
  const left = db.prepare(`SELECT id FROM takeover_run WHERE state = 'running' ORDER BY started_at DESC LIMIT 1`).get() as { id: string } | null;
  if (left) launch(db, left.id);
}

/** Carry on a stopped run's remaining releases. False when a run is going or there's nothing to carry on. */
export function resumeTakeover(db: Database): boolean {
  resumeOnce(db);
  const left = resumableRun(db);
  if (state.running || !left) return false;
  launch(db, left.runId);
  return true;
}

export function stopTakeover(): void {
  state.stopRequested = true;
}
