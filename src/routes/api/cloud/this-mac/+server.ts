import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { cloudConfig } from '$lib/server/cloud/config';
import { restartCloudSync } from '$lib/server/cloud/live';
import { CloudBackupError } from '$lib/server/cloudBackup/client';
import { confirmThisMac } from '$lib/server/cloudBackup/detached';
import { keystore, liveClient, resetCloudBackupState } from '$lib/server/cloudBackup/live';

/**
 * POST → "This is my Mac now": a Mac restored from Booth Cloud claims the desktop (the other Mac
 * is signed out), gets eight new recovery codes (shown once), and starts syncing.
 * 200 { codes }; 409 not_detached; 409 no_key; 502 unreachable.
 */
export const POST: RequestHandler = async () => {
  const cfg = cloudConfig();
  const live = liveClient();
  if (!cfg?.detached || !live) return json({ error: 'not_detached' }, { status: 409 });
  const key = await keystore().get(live.account);
  if (!key) return json({ error: 'no_key' }, { status: 409 });
  try {
    const r = await confirmThisMac({
      client: live.client,
      key,
      save: (settings) => {
        for (const [k, v] of Object.entries(settings)) {
          writeSetting(k, v);
          setEnv(k, v);
        }
      },
      startSync: () => restartCloudSync(),
    });
    resetCloudBackupState();
    return json({ codes: r.codes });
  } catch (e) {
    if (e instanceof CloudBackupError) return json({ error: e.code === 'offline' ? 'unreachable' : e.message }, { status: e.code === 'offline' ? 502 : 409 });
    throw e;
  }
};
