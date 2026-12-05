import { env } from '$lib/server/env';

/**
 * Where this Mac's Booth Cloud is, if it has one. Saved to the settings file by the connect endpoint,
 * or by a recovery on a new Mac, which also saves BOOTH_CLOUD_DETACHED=1: such a Mac only reads from
 * the cloud (no sync, no backup) until "This is my Mac now".
 */
export function cloudConfig(): { url: string; token: string; detached: boolean } | null {
  const url = env.BOOTH_CLOUD_URL?.replace(/\/+$/, '');
  const token = env.BOOTH_CLOUD_TOKEN;
  return url && token ? { url, token, detached: env.BOOTH_CLOUD_DETACHED === '1' } : null;
}
