import { env } from '$lib/server/env';
import {
  createDiscogsClient,
  DISCOGS_BASE,
  DISCOGS_USER_AGENT,
  DiscogsError,
  type DiscogsClient,
} from './client';

export { DiscogsError };
export const BASE = DISCOGS_BASE;
export const USER_AGENT = DISCOGS_USER_AGENT;

function getToken(): string {
  const token = env.DISCOGS_TOKEN;
  if (!token) {
    throw new DiscogsError({ error: 'no_token', message: 'DISCOGS_TOKEN not set in .env' }, 500);
  }
  return token;
}

// One client per token: the onboarding screen can save a new token while the server runs.
let current: { token: string; client: DiscogsClient } | null = null;
function client(): DiscogsClient {
  const token = getToken();
  if (current?.token !== token) {
    current = { token, client: createDiscogsClient({ authorization: () => `Discogs token=${token}`, userAgent: USER_AGENT }) };
  }
  return current.client;
}

/** Requests left in Discogs's one-minute window, as of the last response (see DiscogsClient). */
export function discogsRateRemaining(): number | null {
  return current?.client.rateRemaining() ?? null;
}

export async function discogsFetch(path: string, init: RequestInit = {}): Promise<unknown> {
  return client().request(path, init);
}

/**
 * The desktop's Discogs, as a client for the shared handlers. The token is read
 * on each request, so a missing one surfaces as the request's DiscogsError.
 */
export const desktopDiscogs: DiscogsClient = {
  request: discogsFetch,
  get: async (path) => client().get(path),
  post: async (path, body) => client().post(path, body),
  del: async (path) => client().del(path),
  rateRemaining: discogsRateRemaining,
};
