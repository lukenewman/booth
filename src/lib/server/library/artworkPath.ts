import { homedir } from 'node:os';
import { join } from 'node:path';
import { env } from '$lib/server/env';

/**
 * The folder cover art is cached in and served from: BOOTH_ARTWORK_PATH, else
 * ~/.booth/artwork. Set it for a throwaway server, so its art goes somewhere
 * other than the real folder. Read on every use, like the other folder settings.
 */
export function resolvedArtworkRoot(): string {
  return env.BOOTH_ARTWORK_PATH || join(homedir(), '.booth', 'artwork');
}
