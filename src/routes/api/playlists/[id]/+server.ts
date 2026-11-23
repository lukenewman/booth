import { json, error } from '@sveltejs/kit';
import { refuseSmart } from '$lib/server/library/smartGuard';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getPlaylist, parseTarget } from '$lib/server/library/playlists';
import { answer } from '$lib/server/api/answer';
import { readPlaylistDetail } from '$lib/server/api/reads';
import { applyLocal } from '$lib/server/edits/live';

export const GET: RequestHandler = async ({ params }) => answer(readPlaylistDetail(getDb(), params.id));

export const PATCH: RequestHandler = async ({ params, request }) => {
  const body = await request.json().catch(() => ({}));
  const db = getDb();
  if (!getPlaylist(db, params.id)) throw error(404, `playlist not found: ${params.id}`);
  const name = typeof body.name === 'string' ? body.name.trim() : undefined;
  const target = parseTarget(body.targetMinutes);
  if (target === 'invalid') throw error(400, 'targetMinutes must be a positive integer or null');
  if (body.vinylOnly !== undefined && typeof body.vinylOnly !== 'boolean') throw error(400, 'vinylOnly must be a boolean');
  const vinylOnly: boolean | undefined = body.vinylOnly;
  if (name === undefined && target === undefined && vinylOnly === undefined && body.folderId === undefined) throw error(400, 'name, targetMinutes, vinylOnly or folderId required');
  // A smart playlist can be renamed, but a set length would make it a gig.
  if (target !== undefined || vinylOnly !== undefined) refuseSmart(params.id);
  if (name !== undefined) {
    if (!name) throw error(400, 'name required');
    applyLocal(db, { type: 'playlist.rename', playlistId: params.id, name });
  }
  if (target !== undefined) applyLocal(db, { type: 'playlist.target', playlistId: params.id, minutes: target });
  if (vinylOnly !== undefined) applyLocal(db, { type: 'playlist.vinylOnly', playlistId: params.id, on: vinylOnly });
  if (body.folderId !== undefined) {
    if (body.folderId !== null && typeof body.folderId !== 'string') throw error(400, 'folderId must be a folder id or null');
    applyLocal(db, { type: 'playlist.folder', playlistId: params.id, folderId: body.folderId });
  }
  const after = getPlaylist(db, params.id)!;
  return json({ id: after.id, name: after.name, targetMinutes: after.targetMinutes, vinylOnly: after.vinylOnly });
};

export const DELETE: RequestHandler = async ({ params }) => {
  applyLocal(getDb(), { type: 'playlist.delete', playlistId: params.id });
  return new Response(null, { status: 204 });
};
