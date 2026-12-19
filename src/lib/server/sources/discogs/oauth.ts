import { randomBytes } from 'node:crypto';
import { DISCOGS_BASE, DISCOGS_USER_AGENT, DiscogsError } from './client';

/**
 * Discogs's login (OAuth 1.0a), signed with its PLAINTEXT method: the two
 * secrets joined, which is safe because every call goes over HTTPS.
 */

/** Booth's own key and secret, from its registration on discogs.com. */
export interface Consumer { key: string; secret: string }
/** A token with its secret: the short-lived one that asks, or the lasting one that's granted. */
export interface Login { token: string; secret: string }

const TIMEOUT_MS = 30_000;

/** encodeURIComponent leaves !'()* alone; OAuth wants them encoded too. */
const enc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** What Discogs hands out, and all that may reach the settings file: nothing that could add a line to it. */
export const isSafeToken = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9]{20,100}$/.test(s);

/** The Authorization header for one request. Each needs its own: the nonce may not repeat. */
export function oauthHeader(
  c: Consumer,
  o: { login?: Login; callback?: string; verifier?: string; now?: number; nonce?: string } = {},
): string {
  const params: [string, string | undefined][] = [
    ['oauth_consumer_key', c.key],
    ['oauth_nonce', o.nonce ?? randomBytes(16).toString('hex')],
    ['oauth_signature', `${enc(c.secret)}&${enc(o.login?.secret ?? '')}`],
    ['oauth_signature_method', 'PLAINTEXT'],
    ['oauth_timestamp', String(Math.floor((o.now ?? Date.now()) / 1000))],
    ['oauth_version', '1.0'],
    ['oauth_token', o.login?.token],
    ['oauth_callback', o.callback],
    ['oauth_verifier', o.verifier],
  ];
  return `OAuth ${params.flatMap(([k, v]) => (v === undefined ? [] : [`${k}="${enc(v)}"`])).join(', ')}`;
}

async function tokenCall(method: string, path: string, authorization: string, f: typeof fetch): Promise<Login> {
  const res = await f(`${DISCOGS_BASE}${path}`, {
    method,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: authorization, 'User-Agent': DISCOGS_USER_AGENT },
  });
  if (!res.ok) {
    throw new DiscogsError({ error: 'discogs_error', message: `Discogs ${res.status} during login` }, res.status);
  }
  const answer = new URLSearchParams(await res.text());
  const token = answer.get('oauth_token');
  const secret = answer.get('oauth_token_secret');
  if (!isSafeToken(token) || !isSafeToken(secret)) {
    // Never the answer itself: it may hold a secret.
    throw new DiscogsError({ error: 'discogs_error', message: 'Discogs sent an unexpected login answer' }, 502);
  }
  return { token, secret };
}

/** Step 1: a short-lived token for the approval page, which sends the person back to `callback`. */
export function requestToken(c: Consumer, callback: string, f: typeof fetch = fetch): Promise<Login> {
  return tokenCall('GET', '/oauth/request_token', oauthHeader(c, { callback }), f);
}

/** Step 3: swap the approved token for the lasting one. */
export function accessToken(c: Consumer, request: Login, verifier: string, f: typeof fetch = fetch): Promise<Login> {
  return tokenCall('POST', '/oauth/access_token', oauthHeader(c, { login: request, verifier }), f);
}

/** Step 2: where the person approves Booth. */
export const authorizeUrl = (token: string): string =>
  `https://www.discogs.com/oauth/authorize?oauth_token=${encodeURIComponent(token)}`;
