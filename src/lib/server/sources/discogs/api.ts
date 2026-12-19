import { consumer, hasOldToken, savedLogin } from './credentials';
import {
  createDiscogsClient,
  DISCOGS_BASE,
  DISCOGS_USER_AGENT,
  DiscogsError,
  type DiscogsClient,
} from './client';
import { oauthHeader } from './oauth';

export { DiscogsError };
export const BASE = DISCOGS_BASE;
export const USER_AGENT = DISCOGS_USER_AGENT;

interface Account { token: string; client: DiscogsClient; username: string | null }

// One per login: someone can log in, or switch accounts, while the server runs.
let current: Account | null = null;

/** The connected account. Throws `no_token` when there is none, `invalid_token` when they need to log in again. */
export function account(): Account {
  const login = savedLogin();
  const app = consumer();
  if (!login && !hasOldToken()) {
    throw new DiscogsError({ error: 'no_token', message: 'Discogs isn’t connected.' }, 500);
  }
  if (!login || !app) {
    throw new DiscogsError({ error: 'invalid_token', message: 'Log in to Discogs again.' }, 401);
  }
  if (current?.token === login.token) return current;
  const made: Account = {
    token: login.token,
    username: null,
    client: createDiscogsClient({
      authorization: () => oauthHeader(app, { login }),
      userAgent: USER_AGENT,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await fetch(input, init);
        // Refused, probably revoked on discogs.com: a remembered username must not keep it looking connected.
        if (res.status === 401) made.username = null;
        return res;
      }) as typeof fetch,
    }),
  };
  return (current = made);
}

/** Requests left in Discogs's one-minute window, as of the last response (see DiscogsClient). */
export function discogsRateRemaining(): number | null {
  return current?.client.rateRemaining() ?? null;
}

export async function discogsFetch(path: string, init: RequestInit = {}): Promise<unknown> {
  return account().client.request(path, init);
}

/**
 * The desktop's Discogs, as a client for the shared handlers. The login is read
 * on each request, so a missing one surfaces as the request's DiscogsError.
 */
export const desktopDiscogs: DiscogsClient = {
  request: discogsFetch,
  get: async (path) => account().client.get(path),
  post: async (path, body) => account().client.post(path, body),
  del: async (path) => account().client.del(path),
  rateRemaining: discogsRateRemaining,
};
