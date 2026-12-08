import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { holdsLibrary } from '$lib/server/db/pendingSwap';
import { CloudBackupError } from '$lib/server/cloudBackup/client';
import { liveRestoreDeps } from '$lib/server/cloudBackup/live';
import { prepareRestore } from '$lib/server/cloudBackup/newMac';
import { liveDbPath, liveRestoreDir } from '$lib/server/cloudBackup/newMacLive';

/**
 * POST { snapshot } → download and check that snapshot; { places, tracks, releases, playlists }.
 * 409 has_library when this Mac already has one (a restore never replaces a library);
 * 409 needs_code / not_connected; 502 unreachable.
 */
export const POST: RequestHandler = async ({ request }) => {
  getDb();
  if (holdsLibrary(liveDbPath())) return json({ error: 'has_library' }, { status: 409 });
  const body = (await request.json().catch(() => ({}))) as { snapshot?: unknown };
  if (typeof body.snapshot !== 'string' || !body.snapshot.startsWith('db/')) return json({ error: 'choose a snapshot' }, { status: 400 });
  const deps = await liveRestoreDeps();
  if (deps === 'needs_code') return json({ error: 'needs_code' }, { status: 409 });
  if (deps === 'offline') return json({ error: 'unreachable' }, { status: 502 });
  try {
    return json(await prepareRestore({ client: deps.client, keys: deps.keys, dir: liveRestoreDir() }, body.snapshot));
  } catch (e) {
    if (e instanceof CloudBackupError) return json({ error: e.code === 'offline' ? 'unreachable' : e.message }, { status: e.code === 'offline' ? 502 : 409 });
    return json({ error: e instanceof Error ? e.message : String(e) }, { status: 409 });
  }
};
