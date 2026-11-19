import { error, json } from '@sveltejs/kit';
import type { DiscogsResult } from './discogs';
import type { ReadResult } from './reads';

/** A shared read result as a SvelteKit response: errors through kit's error page, like the routes always did. */
export function answer(r: ReadResult): Response {
  if (r.status >= 400) throw error(r.status, (r.body as { message: string }).message);
  return json(r.body);
}

/** A shared Discogs result as-is: Discogs's error payloads are the body, as the routes always answered them. */
export function answerDiscogs(r: DiscogsResult): Response {
  return json(r.body, { status: r.status, headers: r.headers });
}
