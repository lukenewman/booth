import { json } from '@sveltejs/kit';
import { refuseSmart } from '$lib/server/library/smartGuard';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { listPlaylists } from '$lib/server/library/playlists';
import { applyLocal } from '$lib/server/edits/live';

export const DELETE: RequestHandler = async ({ params }) => {
  refuseSmart(params.id);
  const db = getDb();
  const row = db
    .prepare(`SELECT id FROM playlist_track WHERE playlist_id = ? AND track_id = ?`)
    .get(params.id, params.trackId) as { id: string } | undefined;
  if (row) applyLocal(db, { type: 'entry.remove', playlistId: params.id, entryId: row.id });
  const trackCount = listPlaylists(db).find((p) => p.id === params.id)?.trackCount ?? 0;
  return json({ trackCount });
};
