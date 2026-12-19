import { createDiscogsClient, DiscogsError } from './client';
import { accessToken, authorizeUrl, oauthHeader, requestToken, type Consumer, type Login } from './oauth';

/**
 * The one Discogs login that can be under way: ask Discogs for an approval page,
 * open it, and swap the approval for a lasting login when the browser comes back.
 * Everything it touches is passed in, so tests run it against a fake Discogs.
 */

export type LoginProblem = 'refused' | 'expired' | 'unreachable' | 'failed' | 'not_configured';
export type LoginStatus =
  | { state: 'idle' }
  | { state: 'waiting'; authorizeUrl: string }
  | { state: 'connected'; username: string }
  | { state: LoginProblem };
/** What the returning browser tab is told. `stale`: not the login under way. */
export type ReturnOutcome = 'connected' | 'refused' | 'stale' | 'unreachable' | 'failed';

export interface LoginDeps {
  consumer: () => Consumer | null;
  fetch: typeof fetch;
  open: (url: string) => void;
  save: (login: Login) => void;
  now: () => number;
}

/** How long Discogs keeps an approval page good for. */
const EXPIRES_MS = 15 * 60_000;

interface Attempt {
  request: Login;
  startedAt: number;
  /** Set once the browser is back: a second return shares it. */
  finishing?: Promise<ReturnOutcome>;
}

/** Discogs answering with an error is `failed`; no answer at all is `unreachable`. */
const problem = (e: unknown) => (e instanceof DiscogsError ? 'failed' : 'unreachable');

export function createDiscogsLogin(d: LoginDeps) {
  let attempt: Attempt | null = null;
  /** Where things stand when no attempt is waiting. */
  let settled: LoginStatus = { state: 'idle' };
  /** The request token that last connected, so reloading its tab still says so. */
  let connectedToken: string | null = null;
  /** Which press of Log in is the newest: a slow answer to an older one is dropped. */
  let latest = 0;

  function settle(status: LoginStatus) {
    attempt = null;
    settled = status;
  }

  function expire() {
    // Not while the swap is running: that approval came in time.
    if (attempt && !attempt.finishing && d.now() - attempt.startedAt >= EXPIRES_MS) settle({ state: 'expired' });
  }

  function status(): LoginStatus {
    expire();
    return attempt ? { state: 'waiting', authorizeUrl: authorizeUrl(attempt.request.token) } : settled;
  }

  async function start(callback: string): Promise<LoginStatus> {
    const mine = ++latest;
    settle({ state: 'idle' });
    const consumer = d.consumer();
    if (!consumer) {
      settle({ state: 'not_configured' });
      return status();
    }
    try {
      const request = await requestToken(consumer, callback, d.fetch);
      if (mine !== latest) return status();
      attempt = { request, startedAt: d.now() };
      d.open(authorizeUrl(request.token));
    } catch (e) {
      if (mine === latest) settle({ state: problem(e) });
    }
    return status();
  }

  async function swap(a: Attempt, verifier: string): Promise<ReturnOutcome> {
    try {
      const consumer = d.consumer();
      if (!consumer) throw new DiscogsError({ error: 'no_token' }, 500);
      const login = await accessToken(consumer, a.request, verifier, d.fetch);
      const client = createDiscogsClient({ authorization: () => oauthHeader(consumer, { login }), fetch: d.fetch });
      const { username } = (await client.get('/oauth/identity')) as { username: string };
      // Cancelled, or Log in pressed again, while Discogs was answering.
      if (attempt !== a) return 'stale';
      try {
        d.save(login);
      } catch {
        settle({ state: 'failed' });
        return 'failed';
      }
      connectedToken = a.request.token;
      settle({ state: 'connected', username });
      return 'connected';
    } catch (e) {
      if (attempt !== a) return 'stale';
      const state = problem(e);
      settle({ state });
      return state;
    }
  }

  async function finish(params: URLSearchParams): Promise<ReturnOutcome> {
    expire();
    const denied = params.get('denied');
    const token = denied ?? params.get('oauth_token');
    if (token && !denied && token === connectedToken) return 'connected';
    if (!attempt || token !== attempt.request.token) return 'stale';
    if (attempt.finishing) return attempt.finishing;
    const verifier = params.get('oauth_verifier');
    if (denied || !verifier) {
      settle({ state: 'refused' });
      return 'refused';
    }
    return (attempt.finishing = swap(attempt, verifier));
  }

  /** Give up on any login, waiting or finished. An approval that still arrives saves nothing. */
  function cancel(): void {
    latest++;
    connectedToken = null;
    settle({ state: 'idle' });
  }

  return { start, finish, cancel, status };
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Where Discogs sends the browser back to: the address the page was opened on,
 * always over http (SvelteKit's own origin says https in production). A host
 * that isn't this Mac becomes localhost, so an approval can't be sent elsewhere.
 */
export function callbackUrl(host: string): string {
  const { hostname, port } = new URL(`http://${host}`);
  return `http://${LOOPBACK.includes(hostname) ? hostname : 'localhost'}${port ? `:${port}` : ''}/api/setup/discogs/callback`;
}
