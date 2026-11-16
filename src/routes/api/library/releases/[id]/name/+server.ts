import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { renameRelease, RenameRefused } from '$lib/server/library/rename';
import { writeTags } from '$lib/server/library/tag_writer';
import { readTags } from '$lib/server/library/tags';
import { resolvedLibraryRoot } from '$lib/server/sources/local/ingest_env';
import { isTakeoverRunning } from '$lib/server/takeover/runner';

/** PUT { title, artist, year } → renames a managed release in its files and the library. 400 with a reason when it can't be. */
export const PUT: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => null)) as { title?: unknown; artist?: unknown; year?: unknown } | null;
  if (!body || typeof body.title !== 'string' || typeof body.artist !== 'string' || (body.year != null && typeof body.year !== 'number')) {
    return json({ error: 'Send a title, an artist and a year (or null).' }, { status: 400 });
  }
  if (isTakeoverRunning()) return json({ error: 'Wait for the copying to finish.' }, { status: 409 });
  try {
    const r = await renameRelease(getDb(), { writeTags, readTags, root: resolvedLibraryRoot() }, params.id, { title: body.title, artist: body.artist, year: (body.year as number | null) ?? null });
    return json(r);
  } catch (e) {
    if (e instanceof RenameRefused) return json({ error: e.message }, { status: 400 });
    throw e;
  }
};
