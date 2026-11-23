import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

/** PATCH { name } renames; { parentId } moves (null: to the top level). */
export const PATCH: RequestHandler = async ({ params, request }) => {
  const body = await request.json().catch(() => ({}));
  const db = getDb();
  if (typeof body.name === 'string') {
    if (!body.name.trim()) throw error(400, 'name required');
    applyLocal(db, { type: 'folder.rename', folderId: params.id, name: body.name.trim() });
  }
  if (body.parentId !== undefined) {
    if (body.parentId !== null && typeof body.parentId !== 'string') throw error(400, 'parentId must be a folder id or null');
    applyLocal(db, { type: 'folder.move', folderId: params.id, parentId: body.parentId });
  }
  return new Response(null, { status: 204 });
};

/** DELETE → the folder goes; its playlists and subfolders move up one level. */
export const DELETE: RequestHandler = async ({ params }) => {
  applyLocal(getDb(), { type: 'folder.delete', folderId: params.id });
  return new Response(null, { status: 204 });
};
