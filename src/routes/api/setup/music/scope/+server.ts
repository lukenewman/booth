import { error, json } from '@sveltejs/kit';
import { existsSync, readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { env } from '$lib/server/env';
import { readScope, saveScope, scopeKeys, tracksInScope } from '$lib/server/sources/local/itunes_scope';
import { readMusicPlaylists } from '$lib/server/sources/local/musicPlaylists';
import { parseITunesLibrary } from '$lib/server/sources/local/parse';

/** GET → what comes in from iTunes: { kind: 'library' } | { kind: 'playlists', ids }. */
export const GET: RequestHandler = () => json(readScope());

/**
 * PUT { kind: 'library' } | { kind: 'playlists', ids } → save it for the next
 * sync (BOO-324), which the caller starts. Returns the scope plus, once the
 * library has been read, `trackCount`: the tracks it covers.
 * Nothing already in Booth is removed either way.
 */
export const PUT: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { kind?: unknown; ids?: unknown };
  if (body.kind === 'library') {
    saveScope({ kind: 'library' });
    return json({ ...readScope(), trackCount: covered() });
  }
  if (body.kind !== 'playlists') throw error(400, 'Say whether the whole library or some playlists come in.');
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : [];
  saveScope({ kind: 'playlists', ids });
  return json({ ...readScope(), trackCount: covered() });
};

/** Tracks the saved scope covers in the library as last read; undefined before that, or with none picked. */
function covered(): number | undefined {
  const scope = readScope();
  const path = env.ITUNES_XML_PATH;
  if (!path || !existsSync(path) || (scope.kind === 'playlists' && !scope.ids.length)) return undefined;
  try {
    const { tracks } = parseITunesLibrary(path);
    if (scope.kind === 'library') return tracks.length;
    return tracksInScope(tracks, scopeKeys(readMusicPlaylists(readFileSync(path, 'utf8')), scope.ids)).length;
  } catch {
    return undefined;
  }
}
