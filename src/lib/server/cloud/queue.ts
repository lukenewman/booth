import type { Database } from 'bun:sqlite';
import type { ApplyResult } from '$lib/server/edits/result';
import type { EditBody } from '$lib/server/edits/types';
import { cloudConfig } from './config';
import { enqueue } from './outbox';

/**
 * Queue an edit made here for the cloud: only an applied one, only when a cloud
 * is configured, and with the stamp applying it chose (which can be later than
 * this Mac's clock), so the cloud judges the same edit. Best-effort, like the
 * history logs: a dropped enqueue (or a crash between the commit and the
 * insert) means the cloud misses this edit until the next snapshot carries the
 * full state.
 */
export function queueForCloud(db: Database, result: ApplyResult, body: EditBody): void {
  if (result.status !== 'applied' || !cloudConfig()) return;
  try {
    enqueue(db, { at: result.at ?? new Date().toISOString(), body });
  } catch (e) {
    console.warn('[cloud] could not queue an edit for the cloud:', e);
  }
}
