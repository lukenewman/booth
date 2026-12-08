import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { lastRestoreRun } from '$lib/server/cloudBackup/restore';
import { readRestoreState } from '$lib/server/cloudBackup/newMac';
import { liveRestoreDir } from '$lib/server/cloudBackup/newMacLive';

/** GET → { phase, run }: where a new-Mac restore is (null when none), and its newest run. */
export const GET: RequestHandler = async () => {
  const db = getDb();
  runMigrations(db);
  const st = readRestoreState(liveRestoreDir());
  return json({ phase: st?.phase ?? null, run: st ? lastRestoreRun(db, 'new_mac') : null });
};
