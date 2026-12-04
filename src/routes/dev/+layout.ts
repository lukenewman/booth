// Developer pages (the Your library gallery): served by `bun dev` only, never by a build.
import { dev } from '$app/environment';
import { error } from '@sveltejs/kit';

export const ssr = false;

export function load() {
  if (!dev) error(404, 'Not found');
}
