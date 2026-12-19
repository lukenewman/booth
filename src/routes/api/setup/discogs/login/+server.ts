import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { callbackUrl } from '$lib/server/sources/discogs/login';
import { discogsLogin } from '$lib/server/sources/discogs/login_live';

/** POST → start logging in to Discogs, which opens its approval page in the browser. Answers with the LoginStatus. */
export const POST: RequestHandler = async ({ url }) => json(await discogsLogin.start(callbackUrl(url.host)));

/** GET → the LoginStatus. The waiting screen asks once a second. */
export const GET: RequestHandler = () => json(discogsLogin.status());

/** DELETE → Cancel. Approving on discogs.com afterwards connects nothing. */
export const DELETE: RequestHandler = () => {
  discogsLogin.cancel();
  return json({ ok: true });
};
