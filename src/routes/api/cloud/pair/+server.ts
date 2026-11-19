import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { cloudConfig } from '$lib/server/cloud/config';

/**
 * POST → { code, expiresAt, pairUrl }: a one-time pairing code from the cloud
 * and the address to show as a QR code, which a phone opens to pair. 409 if
 * no cloud is configured; the cloud's own error status otherwise; 502 if it
 * can't be reached.
 */
export const POST: RequestHandler = async () => {
  const config = cloudConfig();
  if (!config) return json({ error: 'not_connected' }, { status: 409 });
  let res: Response;
  try {
    res = await fetch(`${config.url}/api/cloud/v1/pair`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return json({ error: 'unreachable' }, { status: 502 });
  }
  const data = (await res.json().catch(() => null)) as { code?: unknown; expiresAt?: unknown; error?: unknown } | null;
  if (!res.ok || typeof data?.code !== 'string') {
    return json({ error: typeof data?.error === 'string' ? data.error : 'pairing failed' }, { status: res.ok ? 502 : res.status });
  }
  return json({ code: data.code, expiresAt: data.expiresAt, pairUrl: `${config.url}/pair#${data.code}` });
};
