import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDb } from '$lib/server/db';
import { latestMigration } from '$lib/server/db/migrate';
import { applyEdit } from '$lib/server/edits/apply';
import { liveDeps } from '$lib/server/edits/live';
import { cloudConfig } from './config';
import { forgetCloudPosition, outboxCount } from './outbox';
import { createCloudSync, type CloudSyncDeps } from './sync';
import { stripLocalOnly } from './snapshotStrip';
import { resolvedArtworkRoot } from '$lib/server/library/artworkPath';

/**
 * The desktop's sync loop, wired to the real database, network and art folder.
 * Desktop only; started when a cloud is configured (at boot, or on connect).
 */

/** Names the cloud accepts for art (no dotfiles, no paths). */
const gzipAsync = promisify(gzip);
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const TICK_MS = 10_000;
/** How often the timer wakes to see whether a tick is due. Short, so a Mac waking from sleep syncs within seconds. */
const CHECK_MS = 2_000;
const SLEPT_MS = 30_000;
/** Generous: a snapshot upload is tens of megabytes. */
const REQUEST_TIMEOUT_MS = 5 * 60_000;

function liveCloudDeps(config: { url: string; token: string }): CloudSyncDeps {
  return {
    db: getDb(),
    config,
    // A hung request would stall the loop (a tick waits for the last to finish), so every request has a limit.
    fetch: (req) => fetch(req, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    // Straight to applyEdit, not applyLocal: an edit from another device must not go back into the outbox.
    applyRemote: (entry) => applyEdit(getDb(), entry, liveDeps),
    snapshot: async () => {
      const tmp = join(tmpdir(), `booth-cloud-snapshot-${crypto.randomUUID()}.db`);
      try {
        // VACUUM INTO is the consistent copy and runs on this thread (paced by the loop);
        // reading and compressing tens of megabytes happen off it, so the app stays responsive.
        getDb().exec(`VACUUM INTO '${tmp}'`);
        stripLocalOnly(tmp);
        return new Uint8Array(await gzipAsync(await readFile(tmp), { level: 6 }));
      } finally {
        await rm(tmp, { force: true });
      }
    },
    migration: latestMigration,
    artwork: () => {
      const dir = resolvedArtworkRoot();
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return [];
      }
      return names.filter((n) => SAFE_NAME.test(n)).flatMap((name) => {
        const p = join(dir, name);
        try {
          const st = statSync(p);
          return st.isFile() ? [{ name, size: st.size, mtimeMs: st.mtimeMs, read: () => readFileSync(p) }] : [];
        } catch {
          return [];
        }
      });
    },
    now: () => new Date(),
    log: (m) => console.log(m),
  };
}

type LoopState = {
  timer: ReturnType<typeof setInterval> | null;
  sync: ReturnType<typeof createCloudSync> | null;
  running: boolean;
  lastTickAt: number;
  /** The tick in progress, so a reconnect can wait for it to finish with the old cloud. */
  inflight?: Promise<void> | null;
};
// On globalThis, like the other runners, so a dev reload replaces the loop instead of stacking another.
const g = globalThis as typeof globalThis & { __boothCloudSync?: LoopState };
const state: LoopState = (g.__boothCloudSync ??= { timer: null, sync: null, running: false, lastTickAt: 0 });

let started = false;

/** Start the loop if a cloud is configured. Safe to call on every request; only the first call in this module does anything. */
export function startCloudSyncOnce(): void {
  if (started) return;
  started = true;
  restartCloudSync();
}

/** (Re)start the loop with the current settings: after connecting, or a dev reload. */
export function restartCloudSync(): void {
  started = true;
  stopCloudSync();
  const config = cloudConfig();
  if (!config) return;
  // A Mac restored from the cloud only reads until "This is my Mac now": syncing would push its
  // snapshot over the phone's copy and take the phone's edits away from the real Mac.
  if (config.detached) {
    console.log('[cloud] this Mac was restored from Booth Cloud and isn’t syncing until it’s confirmed');
    return;
  }
  const sync = createCloudSync(liveCloudDeps(config));
  state.sync = sync;
  state.lastTickAt = 0;
  const check = () => {
    if (state.sync !== sync || state.running) return;
    const now = Date.now();
    const since = now - state.lastTickAt;
    if (since < TICK_MS) return;
    if (state.lastTickAt && since > SLEPT_MS) console.log('[cloud] the clock jumped (the Mac slept?); syncing now');
    state.lastTickAt = now;
    state.running = true;
    state.inflight = sync.tick().finally(() => { state.running = false; state.inflight = null; });
  };
  const timer = setInterval(check, CHECK_MS);
  // Bun/Node only; the loop must not keep the process alive.
  (timer as unknown as { unref?: () => void }).unref?.();
  state.timer = timer;
  check();
  console.log(`[cloud] syncing with ${config.url}`);
}

/**
 * Start syncing with a cloud just claimed (connect). Its log is new, so where we were in the old
 * one means nothing there: stop the old loop, let a tick in flight finish (it would move the old
 * cursor), forget the old position, then start again. A new loop also starts with no remembered
 * snapshot or version mismatch. The outbox is kept.
 */
export async function startFreshCloudSync(): Promise<void> {
  stopCloudSync();
  await state.inflight;
  forgetCloudPosition(getDb());
  restartCloudSync();
}

/** Stop the loop. The outbox is kept: its edits go to whichever cloud is connected next. */
export function stopCloudSync(): void {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  state.sync = null;
}

export function cloudSyncStatus(): { running: boolean; lastOkAt: string | null; lastError: string | null; outbox: number } {
  if (!state.sync) return { running: false, lastOkAt: null, lastError: null, outbox: outboxCount(getDb()) };
  return { running: true, ...state.sync.status() };
}
