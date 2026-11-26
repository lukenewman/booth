import { quietChanges } from '../db/quietWrites';
import type { Database } from 'bun:sqlite';
import type { ApplyResult } from '$lib/server/edits/result';
import type { EditEntry } from '$lib/server/edits/types';
import { validateEditBody } from '$lib/server/edits/validate';
import { getState, outboxCount, peek, remove, removeSeqs, setState } from './outbox';

/**
 * Keeps this Mac and its Booth Cloud in step. Each tick: send local edits in
 * order, pull other devices' edits after our cursor and apply them with the
 * real dependencies (so managed files get their tag writes), acknowledge them,
 * then send a snapshot if anything changed, then any cover art the cloud lacks.
 * A tick never throws: a cloud that can't be reached leaves everything queued
 * for the next one.
 */

export interface CloudSyncDeps {
  db: Database;
  config: { url: string; token: string };
  fetch: (req: Request) => Promise<Response>;
  /** Apply an edit from another device with the desktop's real dependencies. Must NOT enqueue it to the outbox. */
  applyRemote: (entry: EditEntry) => ApplyResult;
  /** A consistent gzip of the desktop database (VACUUM INTO + gzip, the gzip off the main thread). */
  snapshot: () => Uint8Array | Promise<Uint8Array>;
  migration: () => string;
  /** Checks a pulled edit; the real validator unless a test plays an older build. */
  validate?: typeof validateEditBody;
  /** Cover art files to offer: name, size, mtime, and a reader. */
  artwork: () => { name: string; size: number; mtimeMs: number; read: () => Uint8Array }[];
  now: () => Date;
  log?: (msg: string) => void;
}

class CloudError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const VERSION_MISMATCH = 'Booth Cloud needs updating to match this version of Booth.';
const NEEDS_UPDATE = 'Booth needs updating to read edits from Booth Cloud.';
/** Per edits request: half the cloud's 1 MiB JSON cap. */
const BATCH_BYTES = 512 * 1024;
/** One edit bigger than the budget still goes up alone if it fits the cloud's 1 MiB cap with room for the wrapper. */
const MAX_ENTRY_BYTES = 1024 * 1024 - 1024;
/** How often to retry a snapshot the cloud refused as the wrong version. */
const MISMATCH_RETRY_MS = 30 * 60_000;
/** Snapshots are the whole database: at most one a minute, or 15s apart right after applying phone edits. */
const SNAPSHOT_GAP_MS = 60_000;
const SNAPSHOT_AFTER_PHONE_GAP_MS = 15_000;
/** Answers to one art upload that mean "not this file", as opposed to "not now". */
const ART_REFUSED = new Set([400, 413, 415, 422]);

export function createCloudSync(deps: CloudSyncDeps) {
  let lastOkAt: string | null = null;
  let lastError: string | null = null;
  /** The migration the cloud refused a snapshot for (version mismatch); null when it took the last one. */
  let mismatchedMigration: string | null = null;
  let mismatchedAt = -Infinity;
  let lastSnapshotAttempt = -Infinity;
  /**
   * What the database looked like at the last snapshot push. Kept in memory, not in cloud_state:
   * total_changes() counts per connection, so a stored marker could never match after a restart
   * (the first tick after boot pushes, which is what we want anyway), and writing it would itself
   * move the count it records.
   */
  let pushedMarker: string | null = null;
  /** The cloud's migration, from the header on its last sync answer; null until it has said. */
  let cloudMigration: string | null = null;
  /** Whether the last pull stopped at an edit this build can't read, or paused for a version difference. */
  let pullBlocked = false;
  const log = deps.log ?? (() => {});
  const validate = deps.validate ?? validateEditBody;
  /** The cloud runs another database version, so the edit kinds it knows may not be ours. */
  const versionsDiffer = () => cloudMigration !== null && cloudMigration !== deps.migration();

  async function call(method: string, path: string, init: { json?: unknown; body?: Uint8Array; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { authorization: `Bearer ${deps.config.token}`, ...(init.headers ?? {}) };
    if (init.json !== undefined) headers['content-type'] = 'application/json';
    const res = await deps.fetch(new Request(`${deps.config.url}${path}`, { method, headers, body: init.json !== undefined ? JSON.stringify(init.json) : (init.body as BodyInit | undefined) }));
    cloudMigration = res.headers.get('booth-migration') ?? cloudMigration;
    if (!res.ok) throw new CloudError(res.status, `${method} ${path.split('?')[0]} → ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json() as Promise<any>;
  }

  async function pushEdits(): Promise<number> {
    let sent = 0;
    for (;;) {
      const queued = peek(deps.db, 200);
      if (!queued.length) return sent;
      // Fill the request up to a byte budget, well under the cloud's 1 MiB JSON cap, so a big
      // backlog (reorders of a long playlist) goes up in several requests instead of a 413 forever.
      const batch: { at: string; body: unknown }[] = [];
      let bytes = 0;
      for (const e of queued) {
        const size = Buffer.byteLength(JSON.stringify({ at: e.at, body: e.body })) + 1;
        if (!batch.length) {
          if (size > MAX_ENTRY_BYTES) break;
        } else if (bytes + size > BATCH_BYTES) break;
        batch.push({ at: e.at, body: e.body });
        bytes += size;
      }
      if (!batch.length) {
        // A single edit too big for the cloud to accept can never go up: drop it, like an invalid one.
        log(`[cloud] dropped an edit too large to send (${queued[0].body?.type ?? 'unknown'})`);
        remove(deps.db, queued[0].seq);
        continue;
      }
      const r = await call('POST', '/api/cloud/v1/edits', { json: { entries: batch } });
      const results: { id: number | null; status: string; reason?: string }[] = Array.isArray(r?.results) ? r.results.slice(0, batch.length) : [];
      if (!results.length) throw new Error('the cloud answered without results');
      // Everything the cloud answered for leaves the queue: what it logged (an edit that failed to
      // apply there is logged and replays there) and what it refused as malformed, which retrying
      // can't fix. Entries are in order, so that's a prefix. Log only the type, never the body.
      // A cloud on another version may refuse an edit only because it doesn't know the kind yet:
      // those stay queued until the versions match.
      if (versionsDiffer() && results.some((res) => res.status === 'invalid')) {
        removeSeqs(deps.db, results.flatMap((res, i) => (res.status === 'invalid' ? [] : [queued[i].seq])));
        sent += results.filter((res) => res.status !== 'invalid').length;
        // The kept ones head the queue again: stop here rather than resend them in a loop.
        log(`[cloud] kept ${results.filter((res) => res.status === 'invalid').length} edit(s) the cloud refused until it runs this version of Booth`);
        return sent;
      }
      for (const [i, res] of results.entries()) {
        if (res.status === 'invalid') log(`[cloud] dropped an edit the cloud refused: ${res.reason ?? 'invalid'} (${queued[i].body?.type ?? 'unknown'})`);
      }
      remove(deps.db, queued[results.length - 1].seq);
      sent += results.length;
    }
  }

  async function pullAndApply(): Promise<number> {
    let applied = 0;
    let cursor = Number(getState(deps.db, 'cursor') ?? '0');
    pullBlocked = false;
    pull: for (;;) {
      const r = await call('GET', `/api/cloud/v1/edits?after=${cursor}`);
      if (versionsDiffer()) {
        // Edits from a cloud on another version may be kinds this build can't read, or read
        // differently: leave them all (unacknowledged) until the versions match.
        pullBlocked = true;
        return applied;
      }
      const latest = Number(r.latest ?? 0);
      if (latest < cursor) {
        // The cloud was rebuilt and its ids started again: read it from the start so new edits aren't skipped.
        log(`[cloud] the cloud's latest edit (${latest}) is behind our cursor (${cursor}), so it was rebuilt; resetting the cursor to 0`);
        cursor = 0;
        setState(deps.db, 'cursor', '0');
        setState(deps.db, 'acked', '');
        continue;
      }
      const entries: { id: number; at: string; origin: string; body: unknown }[] = r.entries;
      if (!entries.length) break;
      for (const e of entries) {
        if (e.origin === 'desktop') { cursor = e.id; continue; }
        const v = validate(e.body);
        if (!v.ok) {
          // The cloud checked it before logging it, so this build is older than the edit: stop
          // before it. Moving past would lose it for good (never re-fetched, and acknowledged).
          log(`[cloud] stopped at edit ${e.id}, which this version of Booth can't read: ${v.error}`);
          pullBlocked = true;
          break pull;
        }
        cursor = e.id;
        try {
          const res = deps.applyRemote({ id: String(e.id), at: e.at, origin: e.origin, body: v.body });
          if (res.status === 'applied') applied++;
          else if (res.status === 'missing' || res.status === 'refused') log(`[cloud] edit ${e.id} ${res.status}: ${res.reason}`);
        } catch (err) {
          // One edit that throws must never stall the cursor: log it (no body) and move on.
          log(`[cloud] could not apply edit ${e.id} (${v.body.type}): ${err instanceof Error ? err.message : String(err)}`);
        }
        // After each remote edit, so a crash mid-page never applies one twice.
        setState(deps.db, 'cursor', String(cursor));
      }
      setState(deps.db, 'cursor', String(cursor));
    }
    // Also when the pull stopped early: the desktop's own edits skipped before the stop count as read.
    // Only when it moved: every write counts as a change and would make a snapshot due.
    if (getState(deps.db, 'cursor') !== String(cursor)) setState(deps.db, 'cursor', String(cursor));
    if (getState(deps.db, 'acked') !== String(cursor)) {
      await call('POST', '/api/cloud/v1/edits/ack', { json: { through: cursor } });
      setState(deps.db, 'acked', String(cursor));
    }
    return applied;
  }

  function markerParts(): [number, string] {
    // Background analysis writes don't count: they'd make a whole-database upload due every minute.
    const changes = (deps.db.prepare(`SELECT total_changes() AS n`).get() as { n: number }).n - quietChanges();
    const lastRun = (deps.db.prepare(`SELECT MAX(finished_at) AS f FROM sync_run`).get() as { f: string | null }).f ?? '';
    return [changes, lastRun];
  }
  const marker = () => markerParts().join('|');

  /** Whether the database changed since the last snapshot went up. */
  const snapshotPending = () => pushedMarker !== marker();

  async function pushSnapshot(force = false): Promise<'sent' | 'unchanged' | 'refused'> {
    if (!force && !snapshotPending()) return 'unchanged';
    const cursor = getState(deps.db, 'cursor') ?? '0';
    const migration = deps.migration();
    // A refusal for an older migration says nothing about this one.
    if (mismatchedMigration !== migration) mismatchedMigration = null;
    // Counted from the attempt, so a failing push waits out the same gap as a good one.
    lastSnapshotAttempt = deps.now().getTime();
    // What this copy covers: read before the copy, so anything written while it is compressed and
    // uploaded still counts as unsent and goes up with a later snapshot.
    const [copiedChanges, copiedRun] = markerParts();
    const body = await deps.snapshot();
    try {
      await call('PUT', '/api/cloud/v1/snapshot', { body, headers: { 'booth-migration': migration, 'booth-edits-through': cursor } });
    } catch (e) {
      if (e instanceof CloudError && e.status === 409) {
        mismatchedMigration = migration;
        mismatchedAt = deps.now().getTime();
        lastError = VERSION_MISMATCH;
        return 'refused';
      }
      throw e;
    }
    mismatchedMigration = null;
    // Saving the time is itself a change; add exactly what it added to the pre-copy reading.
    const before = markerParts()[0];
    setState(deps.db, 'snapshot_pushed_at', deps.now().toISOString());
    pushedMarker = `${copiedChanges + (markerParts()[0] - before)}|${copiedRun}`;
    return 'sent';
  }

  /**
   * Whether a tick should send a snapshot now: only when something changed, and paced, because each
   * one is the whole database. A held change stays pending and goes up once the gap allows. After
   * the cloud refused our version, nothing is rebuilt until this build's migration changes.
   */
  function snapshotDue(appliedPhoneEdits: boolean): boolean {
    // After the cloud refused this version, try again only now and then: it may have been updated since.
    if (mismatchedMigration !== null && mismatchedMigration === deps.migration() && deps.now().getTime() - mismatchedAt < MISMATCH_RETRY_MS) return false;
    if (!snapshotPending()) return false;
    const since = deps.now().getTime() - lastSnapshotAttempt;
    return since >= SNAPSHOT_GAP_MS || (appliedPhoneEdits && since >= SNAPSHOT_AFTER_PHONE_GAP_MS);
  }

  /** The art list as of the last push that finished, so an unchanged folder costs no request. */
  let pushedArt: string | null = null;

  async function pushArtwork(): Promise<number> {
    const files = deps.artwork();
    const signature = files.map((f) => `${f.name}:${f.size}:${Math.floor(f.mtimeMs)}`).join('|');
    if (!files.length || signature === pushedArt) return 0;
    let n = 0;
    // In slices, so a large art folder stays well under the cloud's JSON body cap.
    for (let i = 0; i < files.length; i += 1000) {
      const slice = files.slice(i, i + 1000);
      const { missing } = await call('POST', '/api/cloud/v1/artwork/check', { json: { files: slice.map(({ name, size, mtimeMs }) => ({ name, size, mtimeMs })) } });
      const wanted = new Set<string>(missing);
      for (const f of slice) {
        if (!wanted.has(f.name)) continue;
        try {
          await call('PUT', `/api/cloud/v1/artwork/${encodeURIComponent(f.name)}`, { body: f.read(), headers: { 'booth-mtime': String(Math.floor(f.mtimeMs)) } });
          n++;
        } catch (e) {
          // The cloud refusing this one file (too large, a name it won't take) skips it; the rest carry on.
          // Signed out, rate limited or unreachable stops the pass, to retry next tick.
          if (!(e instanceof CloudError) || !ART_REFUSED.has(e.status)) throw e;
          log(`[cloud] the cloud refused cover art ${f.name} (${e.status}); skipping it`);
        }
      }
    }
    pushedArt = signature;
    return n;
  }

  async function tick(): Promise<void> {
    let pushError: string | null = null;
    try {
      await pushEdits();
    } catch (e) {
      // Carry on to the pull: a push that keeps failing must not stop phone edits arriving.
      pushError = e instanceof Error ? e.message : String(e);
      log(`[cloud] sending edits paused: ${pushError}`);
    }
    try {
      const applied = await pullAndApply();
      if (snapshotDue(applied > 0)) await pushSnapshot(true);
      await pushArtwork();
      lastOkAt = deps.now().toISOString();
      lastError = pushError ?? (pullBlocked ? NEEDS_UPDATE : mismatchedMigration !== null ? VERSION_MISMATCH : null);
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      log(`[cloud] sync paused: ${lastError}`);
    }
  }

  return {
    pushEdits, pullAndApply, pushSnapshot, pushArtwork, tick,
    status: () => ({ lastOkAt, lastError, outbox: outboxCount(deps.db) }),
  };
}
