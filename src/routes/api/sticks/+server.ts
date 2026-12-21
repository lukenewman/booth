import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { scanVolume, setUpVolume, sticksOverview } from '$lib/server/stick/service';
import { listVolumes } from '$lib/server/stick/volumes';

/** GET → remembered sticks (plugged in or not, how far behind, any sync job) and new drives. */
export const GET: RequestHandler = async () => json(await sticksOverview(getDb()));

/** POST { uuid, name } → set up a plugged-in drive as a stick, with the playlists it already holds ticked. */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { uuid?: unknown; name?: unknown };
  if (typeof body.uuid !== 'string') throw error(400, 'uuid required');
  const volume = (await listVolumes()).find((v) => v.uuid === body.uuid);
  const found = volume ? await scanVolume(volume) : null;
  let stick;
  try {
    stick = await setUpVolume(getDb(), body.uuid, typeof body.name === 'string' ? body.name.trim() : '', found);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') throw error(403, "macOS isn't letting Booth write to this drive. In System Settings → Privacy & Security → Files & Folders, allow Removable Volumes for the app Booth runs in, then try again.");
    throw error(500, `Booth couldn't write to this drive (${code ?? (e as Error).message}).`);
  }
  if (!stick) throw error(404, 'that drive is no longer plugged in');
  return json({ id: stick.id });
};
