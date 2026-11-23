import { error, json } from '@sveltejs/kit';
import { ulid } from 'ulid';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

/** POST { name, parentId? } → a new folder, at the top level or inside parentId. */
export const POST: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw error(400, 'name required');
  const parentId = typeof body.parentId === 'string' ? body.parentId : null;
  return json(applyLocal(getDb(), { type: 'folder.create', folderId: ulid(), name, parentId }), { status: 201 });
};
