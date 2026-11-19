import { json, error } from '@sveltejs/kit';
import { refuseSmart } from '$lib/server/library/smartGuard';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { listPlaylists } from '$lib/server/library/playlists';
import { applyLocal } from '$lib/server/edits/live';

export const PATCH: RequestHandler = async ({ params, request }) => {
  refuseSmart(params.id);
  const body = await request.json().catch(() => ({}));
  const sectionId = typeof body.sectionId === 'string' ? body.sectionId : '';
  const index = typeof body.index === 'number' && Number.isInteger(body.index) ? body.index : -1;
  if (!sectionId || index < 0) throw error(400, 'sectionId and a non-negative integer index required');
  applyLocal(getDb(), { type: 'entry.move', playlistId: params.id, entryId: params.entryId, sectionId, index });
  return new Response(null, { status: 204 });
};

export const DELETE: RequestHandler = async ({ params }) => {
  refuseSmart(params.id);
  const db = getDb();
  applyLocal(db, { type: 'entry.remove', playlistId: params.id, entryId: params.entryId });
  return json({ trackCount: listPlaylists(db).find((p) => p.id === params.id)?.trackCount ?? 0 });
};
