import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { foundOn } from '$lib/server/stick/service';
import { ignoreVolume } from '$lib/server/stick/sticks';
import { listVolumes } from '$lib/server/stick/volumes';

/** GET → { found }: the playlists the drive already holds and which match Booth's; null when it can't be read. Reads the whole drive, so ask once per drive. */
export const GET: RequestHandler = async ({ params }) => {
  const v = (await listVolumes()).find((x) => x.uuid === params.uuid);
  if (!v) throw error(404, 'that drive is no longer plugged in');
  return json({ found: await foundOn(getDb(), v) });
};

/** POST { ignore: true } → "Not a DJ stick": hide this drive for good. */
export const POST: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { ignore?: unknown };
  if (body.ignore === true) ignoreVolume(getDb(), params.uuid);
  return json({ ok: true });
};
