import { error } from '@sveltejs/kit';
import { refuseSmart } from '$lib/server/library/smartGuard';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { sectionOf } from '$lib/server/library/playlists';
import { applyLocal } from '$lib/server/edits/live';

export const PATCH: RequestHandler = async ({ params, request }) => {
  refuseSmart(params.id);
  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw error(400, 'name required');
  const db = getDb();
  if (!sectionOf(db, params.id, params.sectionId)) throw error(404, `section not found: ${params.sectionId}`);
  applyLocal(db, { type: 'section.rename', playlistId: params.id, sectionId: params.sectionId, name });
  return new Response(null, { status: 204 });
};

export const DELETE: RequestHandler = async ({ params }) => {
  refuseSmart(params.id);
  applyLocal(getDb(), { type: 'section.delete', playlistId: params.id, sectionId: params.sectionId });
  return new Response(null, { status: 204 });
};
