import { json, error } from '@sveltejs/kit';
import { refuseSmart } from '$lib/server/library/smartGuard';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { removeCrateEntry, getPlaylist, listPlaylists } from '$lib/server/library/playlists';
import { recordPlaylistEvent } from '$lib/server/backup';
import { applyLocal } from '$lib/server/edits/live';

export const DELETE: RequestHandler = async ({ params }) => {
  refuseSmart(params.id);
  const db = getDb();
  const before = getPlaylist(db, params.id);
  if (!before) throw error(404, `playlist not found: ${params.id}`);
  const crateRow = before.crate.find((c) => c.entryId === params.entryId);
  if (!crateRow) throw error(404, `crate entry not found: ${params.entryId}`);
  let removedTracks: number;
  if (crateRow.releaseId) {
    ({ removedTracks } = applyLocal(db, { type: 'crate.remove', playlistId: params.id, releaseId: crateRow.releaseId }) as { removedTracks: number });
  } else {
    // A record since deleted from the library has no release to address by:
    // clean the leftover row up directly, desktop only.
    ({ removedTracks } = removeCrateEntry(db, params.id, params.entryId));
    recordPlaylistEvent(db, params.id, { action: 'crate-remove', entryId: params.entryId });
  }
  return json({ removedTracks, trackCount: listPlaylists(db).find((p) => p.id === params.id)?.trackCount ?? 0 });
};
