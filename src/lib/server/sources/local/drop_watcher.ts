import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { env } from '$lib/server/env';
import { mkdirSync, watch as fsWatch } from 'node:fs';
import { checkDrop, failedFromReport } from './drop_check';
import { legacyInboxRoot, moveLegacyInbox } from './legacy_inbox';
import { resolvedInboxRoot, resolvedLibraryRoot } from './ingest_env';
import { getDb } from '$lib/server/db';
import { runSync, syncInFlight } from '$lib/server/library/sync_run';

export interface DropStatus {
  path: string;
  lastCheckedAt: string | null;
  waiting: number;
  zips: number;
  syncing: boolean;
}

export interface DropWatcherDeps {
  inboxRoot: () => string;
  /** The old drop folder of the data folder in use, whose files move to the new one at start; null for none. */
  legacyInboxRoot: () => string | null;
  check: typeof checkDrop;
  sync: () => Promise<{ summary?: { ingest?: { failed: { path: string }[] } } }>;
  /** Watch a folder; call the returned function to stop. */
  watch: (dir: string, onEvent: () => void) => () => void;
  now?: () => number;
  /** A local sync that something else started (boot, scheduler, button), if one is running. */
  busy?: () => Promise<unknown> | undefined;
}

export interface DropTiming {
  pollMs: number;
  debounceMs: number;
  settleMs: number;
}

const DEFAULT_TIMING: DropTiming = { pollMs: 30_000, debounceMs: 1_500, settleMs: 3_000 };

/**
 * Notices drops within seconds: file events (debounced) plus a slow timer as a
 * safety net, since events can be missed. A check is cheap; a sync starts only
 * when a file has settled. Checks never run while a local ingest is in flight,
 * because they share the ingest's settle map.
 */
export function createDropWatcher(deps: DropWatcherDeps, timing: DropTiming = DEFAULT_TIMING) {
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unwatch: (() => void) | undefined;
  let watchedRoot: string | undefined;
  let failed = new Map<string, number>();
  let own: Promise<void> | undefined;
  let waitingOnBusy = false;
  let last = { lastCheckedAt: null as string | null, waiting: 0, zips: 0 };

  const running = () => (own ? own : deps.busy?.());

  function status(): DropStatus {
    return { path: deps.inboxRoot(), ...last, syncing: !!running() };
  }

  function schedule(ms: number) {
    if (!started) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void checkNow(), ms);
    (timer as unknown as { unref?: () => void }).unref?.();
  }

  function arm() {
    const root = deps.inboxRoot();
    if (root === watchedRoot) return;
    unwatch?.();
    unwatch = undefined;
    watchedRoot = root;
    try {
      mkdirSync(root, { recursive: true });
      unwatch = deps.watch(root, () => schedule(timing.debounceMs));
    } catch (e) {
      console.warn('[drop] could not watch the drop folder:', e);
    }
  }

  async function startSync() {
    let threw = false;
    try {
      const run = await deps.sync();
      failed = failedFromReport(run.summary?.ingest?.failed ?? []);
    } catch (e) {
      // Paused for a restore, or a persistent error: wait a full period rather than retry at once.
      threw = true;
      console.warn('[drop] sync failed:', e);
    } finally {
      own = undefined;
      schedule(threw ? timing.pollMs : timing.debounceMs);
    }
  }

  async function checkNow(): Promise<DropStatus> {
    if (!started) return status();
    arm();
    const busy = running();
    if (busy) {
      // Look again once it ends; one waiter is enough.
      if (!waitingOnBusy) {
        waitingOnBusy = true;
        void Promise.resolve(busy)
          .catch(() => {})
          .then(() => {
            waitingOnBusy = false;
            schedule(timing.debounceMs);
          });
      }
      return status();
    }
    let result;
    try {
      result = deps.check(deps.inboxRoot(), failed);
    } catch (e) {
      console.warn('[drop] check failed:', e);
      schedule(timing.pollMs);
      return status();
    }
    last = { lastCheckedAt: result.checkedAt, waiting: result.waiting, zips: result.zips };
    if (result.ready > 0) {
      own = startSync();
    } else {
      schedule(result.waiting > 0 ? timing.settleMs : timing.pollMs);
    }
    return status();
  }

  return {
    start() {
      if (started) return;
      started = true;
      try {
        const legacy = deps.legacyInboxRoot();
        if (legacy) moveLegacyInbox(legacy, deps.inboxRoot());
      } catch (e) {
        console.warn('[drop] could not move files from the old drop folder:', e);
      }
      arm();
      schedule(timing.debounceMs);
    },
    stop() {
      started = false;
      if (timer) clearTimeout(timer);
      timer = undefined;
      unwatch?.();
      unwatch = undefined;
      watchedRoot = undefined;
    },
    checkNow,
    status,
  };
}

function realWatch(dir: string, onEvent: () => void): () => void {
  const w = fsWatch(dir, { recursive: true }, () => onEvent());
  w.on('error', (e) => console.warn('[drop] watch error:', e));
  return () => w.close();
}

const g = globalThis as typeof globalThis & { __boothDropWatcher?: ReturnType<typeof createDropWatcher> };

/** The process-wide watcher. On globalThis so a dev reload doesn't stack a second one. */
export function dropWatcher(): ReturnType<typeof createDropWatcher> {
  return (g.__boothDropWatcher ??= createDropWatcher({
    inboxRoot: () => resolvedInboxRoot(),
    legacyInboxRoot: () => legacyInboxRoot(dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db'))),
    check: (root, failed) => checkDrop(root, failed, resolvedLibraryRoot()),
    watch: realWatch,
    busy: () => syncInFlight('local'),
    sync: async () => {
      const row = await runSync(getDb(), 'local');
      return { summary: row.summary ?? undefined };
    },
  }));
}
