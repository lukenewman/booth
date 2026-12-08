import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { addDestination, backupStatus, BackupError } from '$lib/server/backup/library';
import { libraryRoots, recoverOnce } from '$lib/server/backup/runner';
import { cloudBackupState, refreshCloudBackupState } from '$lib/server/cloudBackup/live';
import { cloudConfig } from '$lib/server/cloud/config';
import { CLOUD_FEATURE } from '$lib/cloudFeature';
import { lastRestoreRun, missingInCloud } from '$lib/server/cloudBackup/restore';
import { expandHome, tildePath } from '$lib/server/sources/local/music_library';

/**
 * GET → the backup status: each destination's last backup, what's not in it, a run in progress;
 * `cloud`: whether this Mac is connected to a Booth Cloud it could back up to; and `restore`:
 * missing files Booth Cloud could bring back, and the last restore of them.
 */
export const GET: RequestHandler = async () => {
  const db = getDb();
  // The dev server reloads code without reopening the database, so a new migration may not be applied yet.
  runMigrations(db);
  recoverOnce(db);
  await refreshCloudBackupState(db);
  const cloud = cloudBackupState();
  const s = backupStatus(db, { libraryRoots: libraryRoots(db), cloud });
  // A build without Booth Cloud (BOO-238) shows only folders, even where a cloud backup was set up.
  if (!CLOUD_FEATURE) s.destinations = s.destinations.filter((d) => d.destination.kind !== 'cloud');
  const m = CLOUD_FEATURE ? missingInCloud(db) : { files: 0, releases: 0, bytes: 0 };
  const restore = { missing: { files: m.files, releases: m.releases, bytes: m.bytes }, last: lastRestoreRun(db, 'missing') };
  return json({ ...s, running: s.running || restore.last?.state === 'running', restore, cloud: { connected: cloudConfig() !== null, ...cloud }, destinations: s.destinations.map((d) => ({ ...d, destination: { ...d.destination, path: d.destination.kind === 'folder' ? tildePath(d.destination.path) : d.destination.path } })) });
};

/** POST { path } → add that folder as a destination. 400 { error } when it won't do. */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { path?: unknown };
  const given = typeof body.path === 'string' ? body.path.trim() : '';
  if (!given) return json({ error: 'Choose a folder.' }, { status: 400 });
  const db = getDb();
  try {
    const d = addDestination(db, expandHome(given), { libraryRoots: libraryRoots(db) });
    return json({ ...d, path: tildePath(d.path) });
  } catch (e) {
    if (e instanceof BackupError) return json({ error: e.message }, { status: 400 });
    throw e;
  }
};
