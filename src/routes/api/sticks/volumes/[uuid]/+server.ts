import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { ignoreVolume } from '$lib/server/stick/sticks';

/** POST { ignore: true } → "Not a DJ stick": hide this drive for good. */
export const POST: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { ignore?: unknown };
  if (body.ignore === true) ignoreVolume(getDb(), params.uuid);
  return json({ ok: true });
};
