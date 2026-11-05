import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { resumeTakeover } from '$lib/server/takeover/runner';

/** POST → carry on a stopped takeover's remaining releases. 409 when a run is going or nothing is left. */
export const POST: RequestHandler = () => {
  const started = resumeTakeover(getDb());
  return json({ started }, { status: started ? 202 : 409 });
};
