import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { setUpVolume, sticksOverview } from '$lib/server/stick/service';

/** GET → remembered sticks (plugged in or not, how far behind, any sync job) and new drives. */
export const GET: RequestHandler = () => json(sticksOverview(getDb()));

/** POST { uuid, name } → set up a plugged-in drive as a stick. */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { uuid?: unknown; name?: unknown };
  if (typeof body.uuid !== 'string') throw error(400, 'uuid required');
  const stick = setUpVolume(getDb(), body.uuid, typeof body.name === 'string' ? body.name.trim() : '');
  if (!stick) throw error(404, 'that drive is no longer plugged in');
  return json({ id: stick.id });
};
