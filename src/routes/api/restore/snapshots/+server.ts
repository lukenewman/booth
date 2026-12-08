import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { CloudBackupError } from '$lib/server/cloudBackup/client';
import { liveClient } from '$lib/server/cloudBackup/live';
import { listSnapshots } from '$lib/server/cloudBackup/newMac';

/** GET → { snapshots: [{ name, at, size }] }, newest first: what a new-Mac restore can start from. */
export const GET: RequestHandler = async () => {
  const live = liveClient();
  if (!live) return json({ error: 'not_connected' }, { status: 409 });
  try {
    return json({ snapshots: await listSnapshots(live.client) });
  } catch (e) {
    if (e instanceof CloudBackupError) return json({ error: e.code === 'offline' ? 'unreachable' : e.message }, { status: e.code === 'offline' ? 502 : 409 });
    throw e;
  }
};
