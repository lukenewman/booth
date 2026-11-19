import { error, json } from '@sveltejs/kit';
import type { ReadResult } from './reads';

/** A shared read result as a SvelteKit response: errors through kit's error page, like the routes always did. */
export function answer(r: ReadResult): Response {
  if (r.status >= 400) throw error(r.status, (r.body as { message: string }).message);
  return json(r.body);
}
