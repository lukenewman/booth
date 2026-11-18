import { json, error } from '@sveltejs/kit';
import { refuseSmart } from '$lib/server/library/smartGuard';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { addRelease, dropRelease, getPlaylist } from '$lib/server/library/playlists';
import { crateEntryIds, recordNewCrateRows, recordPlaylistEvent } from '$lib/server/backup';

/**
 * POST { releaseId } crates the record. With `drop: true` (a record dropped or
 * picked onto a playlist), a plain playlist gets the record's tracks instead and
 * stays plain (BOO-114); a gig crates it as usual.
 */
export const POST: RequestHandler = async ({ params, request }) => {
  refuseSmart(params.id);
  const body = await request.json().catch(() => ({}));
  const releaseId = typeof body.releaseId === 'string' ? body.releaseId : '';
  if (!releaseId) throw error(400, 'releaseId required');
  const db = getDb();
  if (!getPlaylist(db, params.id)) throw error(404, `playlist not found: ${params.id}`);
  if (!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(releaseId)) throw error(404, `release not found: ${releaseId}`);
  const before = crateEntryIds(db, params.id);
  if (body.drop === true) {
    const res = dropRelease(db, params.id, releaseId);
    if (res.kind === 'tracks') {
      const entries = getPlaylist(db, params.id)!.sections.flatMap((s) => s.entries.map((e) => ({ ...e, sectionName: s.name })));
      for (const entryId of res.entryIds) {
        const e = entries.find((x) => x.entryId === entryId);
        if (e) recordPlaylistEvent(db, params.id, { action: 'track-add', entryId, sectionId: e.sectionId, sectionName: e.sectionName, trackId: e.track?.id ?? "", ...e.snapshot });
      }
    }
    recordNewCrateRows(db, params.id, before);
    return json(res.kind === 'tracks' ? { kind: 'tracks', added: res.added } : { kind: 'crated', added: res.added });
  }
  const res = addRelease(db, params.id, releaseId);
  recordNewCrateRows(db, params.id, before);
  return json({ kind: 'crated', added: res.added });
};
