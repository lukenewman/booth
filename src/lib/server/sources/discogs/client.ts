import type { ApiError } from '$lib/types';

/**
 * A Discogs API client for one account. The desktop signs with its saved login
 * (api.ts); Booth Cloud uses its own token. Cloud-safe: no env, no disk, and
 * the fetch is injectable so tests never reach the real Discogs.
 */

export const DISCOGS_BASE = 'https://api.discogs.com';
export const DISCOGS_USER_AGENT = 'booth/0.1 +https://github.com/luke';
const REQUEST_TIMEOUT_MS = 30_000;

export class DiscogsError extends Error {
  constructor(public payload: ApiError, public status: number) {
    super(payload.message ?? payload.error);
  }
}

export interface DiscogsClient {
  /** Any request: a path under the API (or a full URL), answering the parsed JSON, or null for 204. */
  request(path: string, init?: RequestInit): Promise<unknown>;
  get(path: string): Promise<unknown>;
  post(path: string, body?: unknown): Promise<unknown>;
  del(path: string): Promise<unknown>;
  /**
   * Requests left in Discogs's moving one-minute window, as of the last
   * response. Lets bulk background work (the runout filter's identifier
   * prefetch) back off before it starves a user action like an add into a 429.
   */
  rateRemaining(): number | null;
}

export function createDiscogsClient(opts: {
  /** The Authorization header, asked for on every request: a signed one can't be reused. */
  authorization: () => string;
  fetch?: typeof fetch;
  userAgent?: string;
}): DiscogsClient {
  const doFetch = opts.fetch ?? fetch;
  const userAgent = opts.userAgent ?? DISCOGS_USER_AGENT;
  let rateRemaining: number | null = null;

  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const url = path.startsWith('http') ? path : `${DISCOGS_BASE}${path}`;

    // Without a deadline a request in flight when the Mac sleeps (scheduled syncs
    // fire during dark wakes) sits on a dead socket until macOS's own TCP timeout,
    // often hours later. The scheduler skips a source while its run is in flight,
    // so one stuck request silently stops every sync until the lid opens.
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const res = await doFetch(url, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      headers: {
        Authorization: opts.authorization(),
        'User-Agent': userAgent,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });

    const remaining = Number(res.headers.get('X-Discogs-Ratelimit-Remaining'));
    if (Number.isFinite(remaining) && res.headers.has('X-Discogs-Ratelimit-Remaining')) {
      rateRemaining = remaining;
    }

    if (res.status === 401) {
      throw new DiscogsError(
        { error: 'invalid_token', message: 'Discogs stopped accepting Booth’s login.' },
        401,
      );
    }

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('Retry-After') ?? '60');
      throw new DiscogsError({ error: 'rate_limited', retryAfter }, 429);
    }

    if (res.status === 404) {
      throw new DiscogsError({ error: 'not_found' }, 404);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new DiscogsError(
        { error: 'discogs_error', message: `Discogs ${res.status}: ${text.slice(0, 200)}` },
        res.status,
      );
    }

    // 204 No Content for collection delete
    if (res.status === 204) return null;
    return res.json();
  }

  return {
    request,
    get: (path) => request(path),
    post: (path, body) =>
      request(path, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    del: (path) => request(path, { method: 'DELETE' }),
    rateRemaining: () => rateRemaining,
  };
}
