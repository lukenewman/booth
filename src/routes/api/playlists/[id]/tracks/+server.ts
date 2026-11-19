import { json, error } from '@sveltejs/kit';
import { ulid } from 'ulid';
import { refuseSmart } from '$lib/server/library/smartGuard';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { listPlaylists, sectionOf } from '$lib/server/library/playlists';
import { applyLocal } from '$lib/server/edits/live';

function trackCount(id: string): number {
  return listPlaylists(getDb()).find((p) => p.id === id)?.trackCount ?? 0;
}

export const POST: RequestHandler = async ({ params, request }) => {
  refuseSmart(params.id);
  const body = await request.json().catch(() => ({}));
  const trackId = typeof body.trackId === 'string' ? body.trackId : '';
  const sectionId = typeof body.sectionId === 'string' ? body.sectionId : undefined;
  if (!trackId) throw error(400, 'trackId required');
  const db = getDb();
  const refs = db
    .prepare(`SELECT (SELECT 1 FROM playlist WHERE id = ?) AS p, (SELECT 1 FROM track WHERE id = ?) AS t`)
    .get(params.id, trackId) as { p: number | null; t: number | null };
  if (!refs.p) throw error(404, `playlist not found: ${params.id}`);
  if (!refs.t) throw error(404, `track not found: ${trackId}`);
  if (sectionId && !sectionOf(db, params.id, sectionId)) throw error(404, `section not found: ${sectionId}`);
  const res = applyLocal(db, { type: 'entry.add', playlistId: params.id, entryId: ulid(), trackId, sectionId: sectionId ?? null }) as { added: boolean; sectionName: string };
  return json({ added: res.added, sectionName: res.sectionName, trackCount: trackCount(params.id) });
};

export const PATCH: RequestHandler = async ({ params, request }) => {
  refuseSmart(params.id);
  const body = await request.json().catch(() => ({}));
  const order = Array.isArray(body.order)
    ? (body.order as unknown[]).filter((x): x is string => typeof x === 'string')
    : null;
  if (!order) throw error(400, 'order array required');
  applyLocal(getDb(), { type: 'entry.order', playlistId: params.id, trackIds: order });
  return new Response(null, { status: 204 });
};
