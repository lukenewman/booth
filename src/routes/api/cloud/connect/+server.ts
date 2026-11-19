import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { restartCloudSync, stopCloudSync } from '$lib/server/cloud/live';

/**
 * POST { url, setupSecret, deviceName? } → claim a fresh Booth Cloud as this
 * Mac's: the cloud answers with a desktop token and recovery codes; the token
 * is saved to the settings file and the sync loop starts. Answers
 * { recoveryCodes } once (they are shown to the person, never stored or
 * logged). The cloud's 403 (wrong secret) and 409 (already set up) pass
 * through as { error }; 400 for a malformed URL, 502 if it can't be reached.
 *
 * DELETE → forget the cloud and stop syncing. The outbox is kept, so
 * reconnecting carries on where it left off.
 */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { url?: unknown; setupSecret?: unknown; deviceName?: unknown };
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

  writeSetting('BOOTH_CLOUD_URL', url);
  writeSetting('BOOTH_CLOUD_TOKEN', token);
  setEnv('BOOTH_CLOUD_URL', url);
  setEnv('BOOTH_CLOUD_TOKEN', token);
  restartCloudSync();
  return json({ recoveryCodes: data.recoveryCodes });
};

export const DELETE: RequestHandler = () => {
  stopCloudSync();
  writeSetting('BOOTH_CLOUD_URL', '');
  writeSetting('BOOTH_CLOUD_TOKEN', '');
  setEnv('BOOTH_CLOUD_URL', '');
  setEnv('BOOTH_CLOUD_TOKEN', '');
  return json({ ok: true });
};
