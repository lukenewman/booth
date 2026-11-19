import type { Database } from 'bun:sqlite';
import type { ApplyResult } from '$lib/server/edits/result';
import type { EditEntry } from '$lib/server/edits/types';
import { validateEditBody } from '$lib/server/edits/validate';
import { getState, outboxCount, peek, remove, setState } from './outbox';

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
  /** A consistent gzip of the desktop database (VACUUM INTO + gzip). */
  snapshot: () => Uint8Array;
  migration: () => string;
  /** Cover art files to offer: name, size, mtime, and a reader. */
  artwork: () => { name: string; size: number; mtimeMs: number; read: () => Uint8Array }[];
  now: () => Date;
  log?: (msg: string) => void;
}

class CloudError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const VERSION_MISMATCH = 'Booth Cloud needs updating to match this version of Booth.';

export function createCloudSync(deps: CloudSyncDeps) {
  let lastOkAt: string | null = null;
  let lastError: string | null = null;
  let versionMismatch = false;
  /**
   * What the database looked like at the last snapshot push. Kept in memory, not in cloud_state:
   * total_changes() counts per connection, so a stored marker could never match after a restart
   * (the first tick after boot pushes, which is what we want anyway), and writing it would itself
   * move the count it records.
   */
  let pushedMarker: string | null = null;
  const log = deps.log ?? (() => {});

  async function call(method: string, path: string, init: { json?: unknown; body?: Uint8Array; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { authorization: `Bearer ${deps.config.token}`, ...(init.headers ?? {}) };
    if (init.json !== undefined) headers['content-type'] = 'application/json';
    const res = await deps.fetch(new Request(`${deps.config.url}${path}`, { method, headers, body: init.json !== undefined ? JSON.stringify(init.json) : (init.body as BodyInit | undefined) }));
    if (!res.ok) throw new CloudError(res.status, `${method} ${path.split('?')[0]} → ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json() as Promise<any>;
  }

  async function pushEdits(): Promise<number> {
    let sent = 0;
    for (;;) {
      const batch = peek(deps.db, 200);
      if (!batch.length) return sent;
      const r = await call('POST', '/api/cloud/v1/edits', { json: { entries: batch.map((e) => ({ at: e.at, body: e.body })) } });
      const results: { id: number | null; status: string; reason?: string }[] = Array.isArray(r?.results) ? r.results : [];
      // The cloud answered for the whole batch: everything it logged leaves the queue (an edit that
      // failed to apply there is logged and replays there), and so does anything it refused as
      // malformed, which retrying can't fix. Log only the type, never the body.
      for (const [i, res] of results.entries()) {
        if (res.status === 'invalid') log(`[cloud] dropped an edit the cloud refused: ${res.reason ?? 'invalid'} (${batch[i]?.body?.type ?? 'unknown'})`);
      }
      remove(deps.db, batch[batch.length - 1].seq);
      sent += batch.length;
    }
  }

  async function pullAndApply(): Promise<number> {
    let applied = 0;
    let cursor = Number(getState(deps.db, 'cursor') ?? '0');
    for (;;) {
      const r = await call('GET', `/api/cloud/v1/edits?after=${cursor}`);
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
        cursor = e.id;
        if (e.origin === 'desktop') continue;
        const v = validateEditBody(e.body);
        if (!v.ok) { log(`[cloud] skipped a malformed edit ${e.id}: ${v.error}`); continue; }
        try {
          const res = deps.applyRemote({ id: String(e.id), at: e.at, origin: e.origin, body: v.body });
          if (res.status === 'applied') applied++;
          else if (res.status === 'missing' || res.status === 'refused') log(`[cloud] edit ${e.id} ${res.status}: ${res.reason}`);
        } catch (err) {
          // One bad edit must never stall the cursor: log it (no body) and move on.
          log(`[cloud] could not apply edit ${e.id} (${v.body.type}): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      setState(deps.db, 'cursor', String(cursor));
    }
    if (getState(deps.db, 'acked') !== String(cursor)) {
      await call('POST', '/api/cloud/v1/edits/ack', { json: { through: cursor } });
      setState(deps.db, 'acked', String(cursor));
    }
    return applied;
  }

  function marker(): string {
    const changes = (deps.db.prepare(`SELECT total_changes() AS n`).get() as { n: number }).n;
    const lastRun = (deps.db.prepare(`SELECT MAX(finished_at) AS f FROM sync_run`).get() as { f: string | null }).f ?? '';
    return `${changes}|${lastRun}`;
  }

  async function pushSnapshot(force = false): Promise<'sent' | 'unchanged' | 'refused'> {
    if (!force && pushedMarker === marker()) return 'unchanged';
    const cursor = getState(deps.db, 'cursor') ?? '0';
    try {
      await call('PUT', '/api/cloud/v1/snapshot', { body: deps.snapshot(), headers: { 'booth-migration': deps.migration(), 'booth-edits-through': cursor } });
    } catch (e) {
      if (e instanceof CloudError && e.status === 409) { versionMismatch = true; lastError = VERSION_MISMATCH; return 'refused'; }
      throw e;
    }
    versionMismatch = false;
    setState(deps.db, 'snapshot_pushed_at', deps.now().toISOString());
    // total_changes moved while writing the state row; record the marker after that write.
    pushedMarker = marker();
    return 'sent';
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
        await call('PUT', `/api/cloud/v1/artwork/${encodeURIComponent(f.name)}`, { body: f.read(), headers: { 'booth-mtime': String(Math.floor(f.mtimeMs)) } });
        n++;
      }
    }
    pushedArt = signature;
    return n;
  }

  async function tick(): Promise<void> {
    try {
      await pushEdits();
      await pullAndApply();
      // The marker changes whenever phone edits were applied or anything else changed, so this
      // sends after applying phone edits and stays quiet when nothing happened.
      await pushSnapshot();
      await pushArtwork();
      lastOkAt = deps.now().toISOString();
      lastError = versionMismatch ? VERSION_MISMATCH : null;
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
