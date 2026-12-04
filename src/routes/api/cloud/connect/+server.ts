import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { cloudConfig } from '$lib/server/cloud/config';
import { startFreshCloudSync, stopCloudSync } from '$lib/server/cloud/live';
import { getDb } from '$lib/server/db';
import { liveClient, resetCloudBackupState } from '$lib/server/cloudBackup/live';
import { disableCloudBackup, forgetCloudBackupRecords } from '$lib/server/cloudBackup/setup';

/** Backing up to the cloud being left stops: it's told so (if it answers) and the destination goes. */
async function leaveCloudBackup(): Promise<void> {
  try {
    await disableCloudBackup(getDb(), { client: liveClient()?.client ?? null }, { bestEffort: true });
  } catch (e) {
    console.warn('[cloud] could not turn cloud backup off:', e);
  }
  resetCloudBackupState();
}

/**
 * POST { url, setupSecret, deviceName? } → claim a fresh Booth Cloud as this
 * Mac's: the cloud answers with a desktop token and recovery codes; the token
 * is saved to the settings file and the sync loop starts. Answers
 * { recoveryCodes } once (they are shown to the person, never stored or
 * logged). The cloud's 403 (wrong secret) and 409 (already set up) pass
 * through as { error }; 400 for a malformed URL, 502 if it can't be reached.
 * 409 { error: 'already_connected' } unless the request says { replace: true }.
 * If saving the settings fails, the codes still come back, with a warning.
 *
 * DELETE → forget the cloud and stop syncing. The outbox is kept: its
 * unsent edits go up to whichever cloud is connected next.
 *
 * Disconnecting, or replacing the cloud, turns backing up to it off (the
 * Keychain key stays; a different cloud gets its own key when turned on).
 */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { url?: unknown; setupSecret?: unknown; deviceName?: unknown; replace?: unknown };
  // Replacing a working connection loses its place in that cloud and its paired phones: only on purpose.
  if (cloudConfig() && body.replace !== true) return json({ error: 'already_connected' }, { status: 409 });
  const url = typeof body.url === 'string' ? body.url.trim().replace(/\/+$/, '') : '';
  let parsed: URL | null = null;
  try { parsed = new URL(url); } catch { /* malformed */ }
  // The URL lands in the settings file, one line per key: nothing but a plain http(s) origin and path.
  if (!parsed || !/^https?:$/.test(parsed.protocol) || /\s/.test(url)) return json({ error: 'malformed url' }, { status: 400 });
  const setupSecret = typeof body.setupSecret === 'string' ? body.setupSecret : '';
  if (!setupSecret) return json({ error: 'setup secret required' }, { status: 400 });
  const deviceName = typeof body.deviceName === 'string' && body.deviceName.trim() ? body.deviceName.trim() : 'Mac';

  let res: Response;
  try {
    res = await fetch(`${url}/api/cloud/v1/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: setupSecret, deviceName }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return json({ error: 'unreachable' }, { status: 502 });
  }
  const data = (await res.json().catch(() => null)) as { token?: unknown; recoveryCodes?: unknown; error?: unknown } | null;
  if (res.status === 403 || res.status === 409 || res.status === 429) {
    return json({ error: typeof data?.error === 'string' ? data.error : 'refused' }, { status: res.status });
  }
  const token = typeof data?.token === 'string' ? data.token : '';
  if (!res.ok || !/^[A-Za-z0-9_-]{20,200}$/.test(token) || !Array.isArray(data?.recoveryCodes)) {
    return json({ error: 'that address did not answer like a Booth Cloud' }, { status: 502 });
  }

  if (cloudConfig()) await leaveCloudBackup();
  // A fresh cloud holds none of an earlier one's backup, whatever its address.
  forgetCloudBackupRecords(getDb());
  // The cloud is claimed now and the recovery codes exist only in this answer: whatever happens
  // saving the settings, the person must still get them.
  let warning: string | undefined;
  try {
    writeSetting('BOOTH_CLOUD_URL', url);
    writeSetting('BOOTH_CLOUD_TOKEN', token);
  } catch {
    warning = 'Connected for now, but the connection could not be saved; keep these recovery codes to reconnect after Booth restarts.';
    console.warn('[cloud] could not save the cloud connection to the settings file');
  }
  setEnv('BOOTH_CLOUD_URL', url);
  setEnv('BOOTH_CLOUD_TOKEN', token);
  // Setup succeeds only on a cloud nobody has claimed, so its edit log is new whatever the address:
  // the old cursor, ack and snapshot state are reset; the outbox (unsent local edits) is kept.
  await startFreshCloudSync();
  return json({ recoveryCodes: data.recoveryCodes, ...(warning ? { warning } : {}) });
};

export const DELETE: RequestHandler = async () => {
  await leaveCloudBackup();
  stopCloudSync();
  writeSetting('BOOTH_CLOUD_URL', '');
  writeSetting('BOOTH_CLOUD_TOKEN', '');
  setEnv('BOOTH_CLOUD_URL', '');
  setEnv('BOOTH_CLOUD_TOKEN', '');
  return json({ ok: true });
};
