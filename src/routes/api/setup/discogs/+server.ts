import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { DiscogsError } from '$lib/server/sources/discogs/api';
import { forgetLogin } from '$lib/server/sources/discogs/credentials';
import { discogsLogin } from '$lib/server/sources/discogs/login_live';
import { getUsername } from '$lib/server/sources/discogs/username';

/**
 * GET → { status: 'ok', username } | { status: 'no_token' } (not connected) |
 * { status: 'invalid_token' } (log in again: Discogs refused the login, or
 * what's saved is an old pasted token) | { status: 'unreachable' }.
 */
export const GET: RequestHandler = async () => {
  try {
    return json({ status: 'ok', username: await getUsername() });
  } catch (e) {
    const error = e instanceof DiscogsError ? e.payload.error : null;
    return json({ status: error === 'no_token' || error === 'invalid_token' ? error : 'unreachable' });
  }
};

/** DELETE → Disconnect: forget the login, and any still under way. Records already in Booth stay. */
export const DELETE: RequestHandler = () => {
  discogsLogin.cancel();
  forgetLogin();
  return json({ ok: true });
};
