import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { usageSharing } from '$lib/server/usage/live';

/** GET → UsageView: the answer so far, whether this build sends at all, and the next report's exact text. */
export const GET: RequestHandler = () => {
  runMigrations(getDb()); // the dev server reloads code without reopening the database
  return json(usageSharing().view());
};

/** POST { share: boolean } → saves the answer and gives the new view; 400 for anything else. */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => null)) as { share?: unknown } | null;
  if (typeof body?.share !== 'boolean') return json({ error: 'unknown_request' }, { status: 400 });
  runMigrations(getDb());
  usageSharing().answer(body.share);
  return json(usageSharing().view());
};
