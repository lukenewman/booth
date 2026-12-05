import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { isBackupRunning, startRestore } from '$lib/server/backup/runner';
import { cloudConfig } from '$lib/server/cloud/config';
import { missingInCloud } from '$lib/server/cloudBackup/restore';

/**
 * GET → files the library can't find that Booth Cloud holds: { files, releases, bytes, running }.
 * POST → get them back, in the background, where they were: 202 { started: true };
 * 409 { error: 'busy' } while a backup or restore runs; 409 { error: 'detached' } on a Mac
 * restored from the cloud and not yet confirmed (it restores through the new-Mac flow);
 * 400 { error: 'not_connected' } without a cloud.
 */
export const GET: RequestHandler = async () => {
  const db = getDb();
  runMigrations(db);
  const m = missingInCloud(db);
  return json({ files: m.files, releases: m.releases, bytes: m.bytes, running: isBackupRunning() });
};

export const POST: RequestHandler = async () => {
  const cfg = cloudConfig();
  if (!cfg) return json({ error: 'not_connected' }, { status: 400 });
  if (cfg.detached) return json({ error: 'detached' }, { status: 409 });
  const db = getDb();
  runMigrations(db);
  const started = startRestore(db, { kind: 'missing' });
  return started ? json({ started: true }, { status: 202 }) : json({ error: 'busy' }, { status: 409 });
};
