import { error } from '@sveltejs/kit';
import { CLOUD } from '$lib/cloudMode';

// The phone app's pairing link (/pair#<code>). Client-only, like the root page;
// the desktop has no such page.
export const ssr = false;
export const prerender = false;

export function load() {
  if (!CLOUD) error(404, 'Not found');
}
