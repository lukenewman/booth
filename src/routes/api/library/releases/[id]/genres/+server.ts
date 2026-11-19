import { json, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

function exists(id: string): boolean {
  return !!getDb().prepare(`SELECT 1 FROM release WHERE id = ?`).get(id);
}

/**
 * PUT { genres, styles } → set a hand-made override; returns the resolved
 * { genres, styles, genreOrigin }. 404 unknown release, 400 invalid tags.
 */
export const PUT: RequestHandler = async ({ params, request }) => {
  if (!exists(params.id)) return json({ error: 'not_found' }, { status: 404 });
  const body = (await request.json().catch(() => ({}))) as { genres?: unknown; styles?: unknown };
  if (!Array.isArray(body.genres) || !Array.isArray(body.styles)) return json({ error: 'bad body' }, { status: 400 });
  return answer(() => applyLocal(getDb(), {
    type: 'release.tags', releaseId: params.id, tags: { genres: body.genres as string[], styles: body.styles as string[] },
  }));
};

/** DELETE → drop the override; the sources' answer (or untagged) comes back. */
export const DELETE: RequestHandler = async ({ params }) => {
  if (!exists(params.id)) return json({ error: 'not_found' }, { status: 404 });
  return answer(() => applyLocal(getDb(), { type: 'release.tags', releaseId: params.id, tags: null }));
};

/** This route has always answered errors as { error } JSON rather than kit's error page. */
function answer(run: () => unknown): Response {
  try {
    return json(run());
  } catch (e) {
    if (isHttpError(e)) return json({ error: e.status === 404 ? 'not_found' : e.body.message }, { status: e.status });
    throw e;
  }
}
