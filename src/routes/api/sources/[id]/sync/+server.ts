import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSource } from '$lib/server/sources/registry';
import { artworkSettled, runFreshSync, runSync, SyncPausedError } from '$lib/server/library/sync_run';
import { getDb } from '$lib/server/db';
import { NotImplementedError } from '$lib/server/sources/types';
import { DiscogsError } from '$lib/server/sources/discogs/api';

/** `?fresh` waits out a sync in progress rather than joining it, for a source that one started without. */
export const POST: RequestHandler = async ({ params, url }) => {
  const source = getSource(params.id);
  if (!source) throw error(404, `unknown source: ${params.id}`);
  try {
    const run = await (url.searchParams.has('fresh') ? runFreshSync : runSync)(getDb(), source.id);
    await artworkSettled(5_000);
    return json({ source: source.id, ...(run.summary ?? {}) });
  } catch (e) {
    if (e instanceof SyncPausedError) return json({ error: e.message }, { status: 409 });
    if (e instanceof NotImplementedError) {
      throw error(501, e.message);
    }
    if (e instanceof DiscogsError) {
      return json(e.payload, { status: e.status });
    }
    throw e;
  }
};
