import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { cloudConfig } from '$lib/server/cloud/config';
import { cloudSyncStatus } from '$lib/server/cloud/live';

/**
 * GET → { configured, url, running, lastOkAt, lastError, outbox, cloud }:
 * this Mac's side of the sync and the cloud's own /status (null when it
 * can't be reached or nothing is configured). Never includes the token.
 */
export const GET: RequestHandler = async () => {
  const config = cloudConfig();
  let cloud: unknown = null;
  if (config) {
    try {
      const res = await fetch(`${config.url}/api/cloud/v1/status`, {
        headers: { authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) cloud = await res.json();
    } catch {
      /* unreachable: cloud stays null */
    }
  }
  return json({ configured: config !== null, url: config?.url ?? null, ...cloudSyncStatus(), cloud });
};
