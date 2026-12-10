import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { env } from '$lib/server/env';
import { mkdirSync, watch as fsWatch } from 'node:fs';
import { checkDrop, failedFromReport } from './drop_check';
import { legacyInboxRoot, moveLegacyInbox } from './legacy_inbox';
import { SETTLE_MIN_MS } from './ingest_paths';
import { resolvedInboxRoot, resolvedLibraryRoot } from './ingest_env';
import { getDb } from '$lib/server/db';
import type { StuckZip } from './zip_drop';
import { runSync, syncInFlight } from '$lib/server/library/sync_run';

export interface DropStatus {
  path: string;
  lastCheckedAt: string | null;
  waiting: number;
  stuck: StuckZip[];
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
  /** How long to wait before looking again at files still settling. At least the settle window, or the next look finds them not yet old enough. */
  settleMs: number;
  /** The longest wait between tries of a sync that keeps throwing. Default 30 minutes. */
  maxBackoffMs?: number;
}

const DEFAULT_TIMING: DropTiming = { pollMs: 30_000, debounceMs: 1_500, settleMs: SETTLE_MIN_MS + 250, maxBackoffMs: 30 * 60_000 };

/** What a replacement watcher takes over from the one it replaces: plain state only. */
export interface DropCarry {
  started: boolean;
  failed: Map<string, number>;
  last: { lastCheckedAt: string | null; waiting: number; stuck: StuckZip[] };
}

/**
 * Notices drops within seconds: file events (debounced) plus a slow timer as a
 * safety net, since events can be missed. A check is cheap; a sync starts only
 * when a file has settled. Checks never run while a local ingest is in flight,
 * because they share the ingest's settle map.
 */
export function createDropWatcher(deps: DropWatcherDeps, timing: DropTiming = DEFAULT_TIMING, carry?: Omit<DropCarry, 'started'>) {
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unwatch: (() => void) | undefined;
  let watchedRoot: string | undefined;
  let failed = new Map<string, number>(carry?.failed ?? []);
  let own: Promise<void> | undefined;
  let waitingOnBusy = false;
  let readyKeyOfLastCheck: string | undefined;
  let last = { lastCheckedAt: null as string | null, waiting: 0, stuck: [] as StuckZip[], ...carry?.last };
  // A watcher carried over from a build before zips were unpacked has no list of stuck zips.
  if (!Array.isArray(last.stuck)) last.stuck = [];
  // Back-off for a sync that keeps throwing: no new try before `holdUntil`, unless the ready files change or someone asks outright.
  let throws = 0;
  let holdUntil = 0;
  let heldKey: string | undefined;
  const clock = () => (deps.now ?? Date.now)();

  const running = () => (own ? own : deps.busy?.());

  function status(): DropStatus {
    return { path: deps.inboxRoot(), ...last, syncing: !!running() };
  }

  function schedule(ms: number) {
    if (!started) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void tick(), ms);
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
      throws = 0;
      holdUntil = 0;
    } catch (e) {
      // Paused for a restore, or a persistent error: back off (a poll period, then double, up to the cap)
      // rather than retry at once, since each try leaves an error run behind.
      threw = true;
      throws++;
      const wait = Math.min(timing.pollMs * 2 ** (throws - 1), timing.maxBackoffMs ?? 30 * 60_000);
      holdUntil = clock() + wait;
      heldKey = readyKeyOfLastCheck;
      console.warn(`[drop] sync failed (try ${throws}, next in ${Math.round(wait / 1000)} s):`, e);
    } finally {
      own = undefined;
      schedule(threw ? Math.max(0, holdUntil - clock()) : timing.debounceMs);
    }
  }

  /** Someone asking outright (the Check now route) clears any back-off; the timer and file events don't. */
  function checkNow(): Promise<DropStatus> {
    throws = 0;
    holdUntil = 0;
    return tick();
  }

  async function tick(): Promise<DropStatus> {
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
    last = { lastCheckedAt: result.checkedAt, waiting: result.waiting, stuck: result.stuck };
    readyKeyOfLastCheck = result.readyKey;
    if (result.ready > 0) {
      if (throws > 0 && clock() < holdUntil && result.readyKey === heldKey) {
        // Held back; look sooner only if something is still settling and might change the picture.
        const left = holdUntil - clock();
        schedule(result.waiting > 0 ? Math.min(left, timing.settleMs) : left);
        return status();
      }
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
    /** Plain state a replacement watcher can take over. */
    snapshot(): DropCarry {
      return { started, failed: new Map(failed), last: { ...last } };
    },
  };
}

function realWatch(dir: string, onEvent: () => void): () => void {
  const w = fsWatch(dir, { recursive: true }, () => onEvent());
  w.on('error', (e) => console.warn('[drop] watch error:', e));
  return () => w.close();
}

type Watcher = ReturnType<typeof createDropWatcher>;
const g = globalThis as typeof globalThis & { __boothDropWatcher?: Watcher };

function realWatcher(carry?: Omit<DropCarry, 'started'>): Watcher {
  return createDropWatcher(
    {
      inboxRoot: () => resolvedInboxRoot(),
      legacyInboxRoot: () => legacyInboxRoot(dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db'))),
      check: (root, failed) => checkDrop(root, failed, resolvedLibraryRoot()),
      watch: realWatch,
      busy: () => syncInFlight('local'),
      sync: async () => {
        const row = await runSync(getDb(), 'local');
        return { summary: row.summary ?? undefined };
      },
    },
    DEFAULT_TIMING,
    carry,
  );
}

// A dev reload loads this module again while the process-wide watcher still
// holds the old module's functions. Stop it (so two never run at once) and
// replace it with one built from this code, keeping only plain state, and
// starting it only if the old one was started.
{
  const old = g.__boothDropWatcher;
  if (old) {
    let carry: DropCarry | undefined;
    try {
      carry = old.snapshot?.();
    } catch {
      // An older build's watcher has no snapshot: start fresh.
    }
    try {
      old.stop();
    } catch {
      // Already stopped.
    }
    const fresh = realWatcher(carry);
    g.__boothDropWatcher = fresh;
    if (carry?.started) fresh.start();
  }
}

/** The process-wide watcher. On globalThis so it is one per process; a dev reload replaces it (above). */
export function dropWatcher(): Watcher {
  return (g.__boothDropWatcher ??= realWatcher());
}
