import { env } from '$lib/server/env';

/** Where this Mac's Booth Cloud is, if it has one. Saved to the settings file by the connect endpoint (Task 7). */
export function cloudConfig(): { url: string; token: string } | null {
  const url = env.BOOTH_CLOUD_URL?.replace(/\/+$/, '');
  const token = env.BOOTH_CLOUD_TOKEN;
  return url && token ? { url, token } : null;
}
