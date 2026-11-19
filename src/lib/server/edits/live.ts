import { error } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import { recordAnnotation, recordPlaylistEvent, recordStyleColor } from '$lib/server/backup';
import { cloudConfig } from '$lib/server/cloud/config';
import { enqueue } from '$lib/server/cloud/outbox';
import { writeReleaseSoon, writeTracksSoon } from '$lib/server/library/ownedWritesLive';
import { runFreshSync } from '$lib/server/library/sync_run';
import { applyEdit, type ApplyDeps } from './apply';
import type { EditBody } from './types';

/** The desktop's real history logs, managed-file queue and Discogs sync. Desktop only. */
export const liveDeps: ApplyDeps = {
  localOrigin: 'desktop',
  journal: {
    annotation: (db, kind, id, action, value, meta) => recordAnnotation(db, kind, id, action, value, meta),
    styleColor: (style, slot, meta) => recordStyleColor(style, slot, meta),
    playlist: (db, playlistId, body, meta) => recordPlaylistEvent(db, playlistId, body, meta),
  },
  ownedWrites: {
    tracks: (db, ids) => writeTracksSoon(db, ids),
    release: (db, id) => writeReleaseSoon(db, id),
  },
  requestDiscogsSync: (db: Database) => {
    runFreshSync(db, 'discogs').catch((e) => console.warn('[edits] discogs sync after a cloud change failed:', e));
  },
};

/**
 * Apply an edit made here, now. Answers a missing target with 404 and a
 * refusal with its code, the way the routes did before they came through here.
 */
export function applyLocal(db: Database, body: EditBody): unknown {
  const r = applyEdit(db, { at: new Date().toISOString(), origin: 'desktop', body }, liveDeps);
  if (r.status === 'missing') throw error(404, r.reason ?? 'not found');
  if (r.status === 'refused') throw error(r.code ?? 400, r.reason ?? 'refused');
  if (r.status === 'applied' && cloudConfig()) enqueue(db, { at: r.at ?? new Date().toISOString(), body });
  return r.data;
}
