import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getPlaylist, isSmart } from '$lib/server/library/playlists';
import { applyLocal } from '$lib/server/edits/live';
import { expandDrop } from '$lib/server/edits/playlists';

/**
 * POST { releaseId } crates the record. With `drop: true` (a record dropped or
 * picked onto a playlist), a plain playlist gets the record's tracks instead and
 * stays plain (BOO-114); a gig crates it as usual.
 */
export const POST: RequestHandler = async ({ params, request }) => {
  const db = getDb();
  if (isSmart(db, params.id)) throw error(409, 'smart playlists are read-only');
  const body = await request.json().catch(() => ({}));
  const releaseId = typeof body.releaseId === 'string' ? body.releaseId : '';
  if (!releaseId) throw error(400, 'releaseId required');
  if (!getPlaylist(db, params.id)) throw error(404, `playlist not found: ${params.id}`);
  if (!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(releaseId)) throw error(404, `release not found: ${releaseId}`);
  if (body.drop === true) {
    const edits = expandDrop(db, params.id, releaseId);
    if (edits.length === 1 && edits[0].type === 'crate.add') {
      const res = applyLocal(db, edits[0]) as { added: boolean };
      return json({ kind: 'crated', added: res.added });
    }
    let added = 0;
    for (const e of edits) if ((applyLocal(db, e) as { added: boolean }).added) added++;
    return json({ kind: 'tracks', added });
  }
  const res = applyLocal(db, { type: 'crate.add', playlistId: params.id, releaseId }) as { added: boolean };
  return json({ kind: 'crated', added: res.added });
};
