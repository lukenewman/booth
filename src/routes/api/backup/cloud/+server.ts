import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { cloudConfig } from '$lib/server/cloud/config';
import { CloudBackupError } from '$lib/server/cloudBackup/client';
import { keystore, liveClient, resetCloudBackupState } from '$lib/server/cloudBackup/live';
import { disableCloudBackup, enableCloudBackup } from '$lib/server/cloudBackup/setup';

/**
 * POST { code? } → turn Booth Cloud backup on. 200 { codes } with eight new
 * recovery codes, shown once (null when the key in the Keychain was reused);
 * 409 needs_code when the cloud has a backup this Mac's Keychain can't read;
 * 403 wrong_code; 409 not_connected; 502 when the cloud can't be reached.
 *
 * DELETE → turn it off: the cloud starts its 90-day clock, the key stays.
 */
export const POST: RequestHandler = async ({ request }) => {
  const db = getDb();
  runMigrations(db);
  const live = liveClient();
  if (!live) return json({ error: 'not_connected' }, { status: 409 });
  const body = (await request.json().catch(() => ({}))) as { code?: unknown };
  const code = typeof body.code === 'string' && body.code.trim() ? body.code.trim() : undefined;
  try {
    const r = await enableCloudBackup(db, { client: live.client, keystore: keystore(), account: live.account, cloudUrl: live.url, detached: cloudConfig()?.detached }, { code });
    resetCloudBackupState();
    if (r.ok) return json({ codes: r.codes });
    if ('needsCode' in r) return json({ error: 'needs_code' }, { status: 409 });
    return json({ error: r.error }, { status: r.error === 'wrong_code' ? 403 : 409 });
  } catch (e) {
    if (e instanceof CloudBackupError) return json({ error: e.code === 'offline' ? 'unreachable' : e.message }, { status: e.code === 'offline' ? 502 : 409 });
    throw e;
  }
};

export const DELETE: RequestHandler = async () => {
  const db = getDb();
  runMigrations(db);
  try {
    await disableCloudBackup(db, { client: liveClient()?.client ?? null });
  } catch (e) {
    if (e instanceof CloudBackupError) return json({ error: e.code === 'offline' ? 'unreachable' : e.message }, { status: e.code === 'offline' ? 502 : 409 });
    throw e;
  }
  resetCloudBackupState();
  return json({ ok: true });
};
