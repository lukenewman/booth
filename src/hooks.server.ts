import type { Handle } from '@sveltejs/kit';
import { building } from '$app/environment';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { env, setEnv } from '$lib/server/env';
import { getDb } from '$lib/server/db';
import { runSync } from '$lib/server/library/sync_run';
import { listSources } from '$lib/server/sources/registry';
import { listFolderSources } from '$lib/server/library/folders';
import { savedLogin } from '$lib/server/sources/discogs/credentials';
import { dropWatcher } from '$lib/server/sources/local/drop_watcher';
import { adoptLegacyLibrary } from '$lib/server/sources/local/legacy_library';
import { defaultLibraryRoot } from '$lib/server/sources/local/ingest_paths';
import { createScheduler, parseIntervalMinutes } from '$lib/server/library/scheduler';
import { maybeSnapshot, seedPlaylistJournal } from '$lib/server/backup';
import { maybeCloudBackup } from '$lib/server/backup/runner';
import { loadSettingsFile, writeSetting } from '$lib/server/settings';
import { resumeOnce } from '$lib/server/takeover/runner';
import { resumeOwnedWritesOnce } from '$lib/server/library/ownedWritesLive';
import { recoverHandoverOnce } from '$lib/server/handover/engine';
import { cloudConfig } from '$lib/server/cloud/config';
import { CLOUD_FEATURE } from '$lib/cloudFeature';
import { startCloudSyncOnce } from '$lib/server/cloud/live';
import { carryOnNewMacRestore } from '$lib/server/cloudBackup/newMacLive';
import { setAnalysisScope, setPriorityProvider, startAnalysisQueue } from '$lib/server/analysis/queue';
import { deckPriorityFiles } from '$lib/server/deck/priority';
import { stickPriorityFiles } from '$lib/server/stick/sticks';
import { startLog, watchJobsOnce } from '$lib/server/log/live';
import { startUsageOnce } from '$lib/server/usage/live';

// SvelteKit imports this module (and renders pages through `handle`) while
// building. Everything below that reads settings, opens the library or starts
// a sync is boot work for a running server, so it is skipped when `building`:
// a build must never touch ~/.booth.

// What the app saved (connected sources, chosen folders) on top of .env.
if (!building) {
  loadSettingsFile();
  startLog();
}

const triggered = new Set<string>();
const BOOT_RETRY_MS = 5 * 60_000;

function autoSyncOnce(sourceId: string) {
  if (triggered.has(sourceId)) return;
  triggered.add(sourceId);
  // Fire and forget — errors logged but don't fail requests.
  runSync(getDb(), sourceId)
    .then((run) => {
      if (run.error) {
        console.warn(`[boot] ${sourceId} sync failed:`, run.error);
      } else {
        console.log(`[boot] ${sourceId} sync`, run.summary);
      }
    })
    .catch((e) => {
      console.warn(`[boot] ${sourceId} sync failed:`, e);
      // Allow a retry, but not on the very next request: the UI polls about
      // once a second, and re-arming straight away turned a persistent failure
      // (a revoked login) into a failed run every second (BOO-185).
      const timer = setTimeout(() => triggered.delete(sourceId), BOOT_RETRY_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
    });
}

/**
 * Sources worth syncing: skip stubs, skip `local` until there is something
 * local to sync (see hasLocalMusic), and skip
 * Discogs until someone has logged in to it. Re-read on every request, so connecting
 * Discogs makes the next request start its first sync.
 */
function eligibleSourceIds(): string[] {
  return listSources()
    .filter((s) => !s.isStub)
    .filter((s) => !(s.id === 'local' && !hasLocalMusic()))
    .filter((s) => !(s.id === 'discogs' && !savedLogin()))
    .map((s) => s.id);
}

/**
 * Music.app's library, Booth's chosen folder or a folder source: any one is
 * enough for the local sync, so music that is only folders syncs too
 * (BOO-173). Before any is set the sync would only create empty folders.
 */
function hasLocalMusic(): boolean {
  return !!env.ITUNES_XML_PATH?.trim() || !!env.BOOTH_LIBRARY_PATH?.trim() || listFolderSources(getDb()).length > 0;
}

/**
 * On the first request after server start, kick off a background sync for
 * every eligible source. Each source fires at most once per process.
 */
function autoSyncAll() {
  for (const id of eligibleSourceIds()) autoSyncOnce(id);
}

/**
 * The boot hook above fires once per process, which is invisible under
 * `bun dev` (it restarts constantly) but means an always-on production server
 * stops syncing forever. This adds the recurring pass, alongside the boot
 * hook rather than replacing it, so a restart still syncs immediately.
 */
// A dev reload re-runs this module with fresh variables, but the old interval
// keeps firing. Left alone, each reload added a scheduler, and after a session
// of edits a tick fired seven Discogs syncs at once into the rate limit. The
// timer lives on globalThis so a reload replaces it instead.
const g = globalThis as typeof globalThis & { __boothSyncTimer?: ReturnType<typeof setInterval> };
let schedulerStarted = false;
function startScheduledSync() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  if (g.__boothSyncTimer) clearInterval(g.__boothSyncTimer);
  g.__boothSyncTimer = undefined;

  const minutes = parseIntervalMinutes(env.BOOTH_SYNC_INTERVAL_MINUTES);
  if (minutes === 0) {
    console.log('[sync] scheduler disabled (BOOTH_SYNC_INTERVAL_MINUTES=0)');
    return;
  }

  const scheduler = createScheduler({
    sourceIds: eligibleSourceIds,
    // Log successes too: runSync is silent on success, so without this a
    // scheduled tick leaves no trace and an always-on server gives you no way
    // to tell "syncing fine" from "scheduler died months ago".
    sync: async (id) => {
      const run = await runSync(getDb(), id);
      console.log(`[sync] ${id}`, run.summary);
      // A sync is when the bulk of the database changes, so it is the moment a
      // whole-DB snapshot is worth taking. Rate-limited inside maybeSnapshot.
      maybeSnapshot(getDb(), `after ${id} sync`);
      // Booth Cloud backs up after a sync that brought something new, at most hourly.
      try { maybeCloudBackup(getDb()); } catch (e) { console.warn('[backup] automatic cloud backup failed to start:', e); }
      return run;
    },
    onError: (id, err) => console.warn(`[sync] ${id} scheduled sync failed:`, err),
  });

  const timer = setInterval(() => void scheduler.tick(), minutes * 60_000);
  g.__boothSyncTimer = timer;
  // Cast rather than call directly: `setInterval` resolves to the DOM overload
  // (returning `number`) in some type configurations, and `unref` is Bun/Node
  // only. The timer must not be what keeps the process alive.
  (timer as unknown as { unref?: () => void }).unref?.();
  console.log(`[sync] scheduler running every ${minutes}m`);
}

// Notices files dropped into Add to Library within seconds. Idempotent, and
// gated like the scheduler: off for a frozen library and when syncing is off.
function startDropWatcher() {
  if (parseIntervalMinutes(env.BOOTH_SYNC_INTERVAL_MINUTES) === 0) return;
  dropWatcher().start();
}

// Before any sync: an install that never chose a Booth folder filed its drops in
// the data folder, and the default has moved since. Idempotent.
let legacyLibraryChecked = false;
function adoptLegacyLibraryOnce() {
  if (legacyLibraryChecked) return;
  legacyLibraryChecked = true;
  try {
    adoptLegacyLibrary({
      dataDir: dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db')),
      saved: env.BOOTH_LIBRARY_PATH || env.BOOTH_SUGGESTED_LIBRARY_PATH,
      defaultRoot: defaultLibraryRoot(),
      save: (path) => {
        writeSetting('BOOTH_LIBRARY_PATH', path);
        setEnv('BOOTH_LIBRARY_PATH', path);
      },
      log: (line) => console.log(line),
    });
  } catch (e) {
    console.warn('[library] could not check the old library folder:', e);
  }
}

let snapshotChecked = false;
function snapshotOnBoot() {
  if (snapshotChecked) return;
  snapshotChecked = true;
  maybeSnapshot(getDb(), 'boot');
  seedPlaylistJournal(getDb());
}

// BOOTH_NO_SYNC=1 runs booth against a frozen library: no boot sync, no
// scheduler, no usage reports. The site's demo library depends on it, since a boot sync would
// pull the whole Discogs collection back into the pruned copy.
const syncDisabled = env.BOOTH_NO_SYNC === '1';
let analysisStarted = false;
let restoreCarriedOn = false;

export const handle: Handle = async ({ event, resolve }) => {
  // Prerendering the cloud build's fallback page lands here; just render it.
  if (building) return resolve(event);
  // A build without Booth Cloud (BOO-238) has none of its routes: connecting, pairing, cloud backup, restoring.
  if (!CLOUD_FEATURE && /^\/api\/(cloud|restore|backup\/cloud)(\/|$)/.test(event.url.pathname)) return new Response('Not found', { status: 404 });
  watchJobsOnce();
  adoptLegacyLibraryOnce();
  if (!syncDisabled) {
    autoSyncAll();
    startScheduledSync();
    startUsageOnce();
    startDropWatcher();
  }
  snapshotOnBoot();
  // A takeover the last server was in the middle of carries on, and whatever
  // a crash left in its staging folder is cleared.
  resumeOnce(getDb());
  resumeOwnedWritesOnce(getDb());
  // A hand-over interrupted between recording a move and making it is resolved.
  recoverHandoverOnce(getDb());
  // Booth's own analysis, in the background, of the files that are wanted.
  // BOOTH_NO_ANALYSIS=1 turns it off (demo libraries, throwaway servers).
  // Once per process: a later call would re-scan for pending files on every request.
  if (env.BOOTH_NO_ANALYSIS !== '1' && !analysisStarted) {
    analysisStarted = true;
    // The deck's open track first, then tracks headed to a stick.
    setPriorityProvider((db) => [...deckPriorityFiles(), ...stickPriorityFiles(db)]);
    // On request unless the whole library is switched on (BOO-181); read here, after the settings file.
    setAnalysisScope(env.BOOTH_ANALYSIS_SCOPE === 'library' ? 'library' : 'requested');
    startAnalysisQueue(getDb());
  }
  // A new-Mac restore from Booth Cloud carries on bringing files back once the restored library is open.
  if (!restoreCarriedOn && CLOUD_FEATURE) {
    restoreCarriedOn = true;
    try { carryOnNewMacRestore(getDb()); } catch (e) { console.warn('[restore] could not carry on:', e); }
  }
  // With a Booth Cloud configured, keep it in step. Nothing at all runs without one.
  if (cloudConfig()) startCloudSyncOnce();
  // Inside the desktop app, mark the page before any script runs so its own
  // title bar takes the space up front instead of shifting the layout later.
  if (!globalThis.__boothDesktop) return resolve(event);
  return resolve(event, {
    transformPageChunk: ({ html }) => html.replace('<html lang="en">', '<html lang="en" data-desktop>'),
  });
};
