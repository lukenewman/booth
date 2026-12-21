import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { stickPage } from '$lib/server/stick/service';
import { deleteStick, getStick, renameStick, setClearFolders, setSelection } from '$lib/server/stick/sticks';

/** GET → the stick, the library tree to tick from, a preview of the next sync (when plugged in), and its job. */
export const GET: RequestHandler = async ({ params }) => {
  const page = await stickPage(getDb(), params.id);
  if (!page) throw error(404, 'no such stick');
  return json(page);
};

/** PATCH { name?, selection?, clearFolders? } */
export const PATCH: RequestHandler = async ({ params, request }) => {
  const db = getDb();
  if (!getStick(db, params.id)) throw error(404, 'no such stick');
  const body = (await request.json().catch(() => ({}))) as { name?: unknown; clearFolders?: unknown; selection?: { folderIds?: unknown; playlistIds?: unknown } };
  if (typeof body.name === 'string') renameStick(db, params.id, body.name);
  if (typeof body.clearFolders === 'boolean') setClearFolders(db, params.id, body.clearFolders);
  if (body.selection) {
    const ids = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
    // Drop anything no longer in the library.
    const known = (table: string, list: string[]) => list.filter((id) => db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
    setSelection(db, params.id, { folderIds: known('playlist_folder', ids(body.selection.folderIds)), playlistIds: known('playlist', ids(body.selection.playlistIds)) });
  }
  return json(await stickPage(db, params.id));
};

/** DELETE → forget the stick: its row, playlist choices and sync history. Nothing on the stick changes. */
export const DELETE: RequestHandler = ({ params }) => {
  deleteStick(getDb(), params.id);
  return json({ ok: true });
};
