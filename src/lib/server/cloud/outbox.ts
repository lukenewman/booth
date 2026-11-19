import type { Database } from 'bun:sqlite';
import type { EditBody } from '$lib/server/edits/types';

/** Edits made here, in order, until the cloud confirms it has them. Pure DB so it can be tested in memory. */

export function enqueue(db: Database, entry: { at: string; body: EditBody }): void {
  db.prepare(`INSERT INTO cloud_outbox (at, body) VALUES (?, ?)`).run(entry.at, JSON.stringify(entry.body));
}

export function peek(db: Database, limit = 200): { seq: number; at: string; body: EditBody }[] {
  return (db.prepare(`SELECT seq, at, body FROM cloud_outbox ORDER BY seq LIMIT ?`).all(limit) as { seq: number; at: string; body: string }[])
    .map((r) => ({ seq: r.seq, at: r.at, body: JSON.parse(r.body) as EditBody }));
}

export function remove(db: Database, throughSeq: number): void {
  db.prepare(`DELETE FROM cloud_outbox WHERE seq <= ?`).run(throughSeq);
}

/** Remove these entries only, leaving any between them queued. */
export function removeSeqs(db: Database, seqs: number[]): void {
  const del = db.prepare(`DELETE FROM cloud_outbox WHERE seq = ?`);
  db.transaction(() => { for (const seq of seqs) del.run(seq); })();
}

export function outboxCount(db: Database): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM cloud_outbox`).get() as { n: number }).n;
}

export function getState(db: Database, key: string): string | null {
  return (db.prepare(`SELECT value FROM cloud_state WHERE key = ?`).get(key) as { value: string } | null)?.value ?? null;
}

export function setState(db: Database, key: string, value: string): void {
  db.prepare(`INSERT INTO cloud_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}

/**
 * Forget where we were in a cloud's log: its cursor, what it acknowledged, when it last took a
 * snapshot. For connecting to a cloud whose log is not that one. The outbox stays: those are this
 * Mac's own unsent edits, and they apply on any cloud.
 */
export function forgetCloudPosition(db: Database): void {
  db.prepare(`DELETE FROM cloud_state WHERE key IN ('cursor', 'acked', 'snapshot_pushed_at')`).run();
}
