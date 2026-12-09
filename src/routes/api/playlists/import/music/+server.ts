import { error, json } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { currentMusicXml, isLiveSnapshot } from '$lib/server/sources/local/music_live';
import { getDb } from '$lib/server/db';
import { liveDeps } from '$lib/server/edits/live';
import { ImportError, importPlaylists, importState, musicTrackFor } from '$lib/server/library/playlistImport';
import { readMusicPlaylists } from '$lib/server/sources/local/musicPlaylists';
import { syncSettled } from '$lib/server/library/sync_run';

async function read() {
  let path: string | null;
  try { path = await currentMusicXml(); } catch (e) { throw error(400, (e as Error).message); }
  if (!path) throw error(400, 'Booth isn’t connected to your iTunes library yet.');
  try { return readMusicPlaylists(readFileSync(path, 'utf8')); } catch {
    if (isLiveSnapshot(path)) throw error(400, 'Booth couldn’t read the Music app’s library. Try again.');
    throw error(400, `Booth couldn’t read the iTunes library export at ${path}. Export it again from the Music app (File → Library → Export Library…).`);
  }
}

/** GET → Music.app's playlists and folders, with what was imported before. */
export const GET: RequestHandler = async () => {
  const items = await read();
  const state = importState(getDb(), 'music', items);
  return json({ items: items.map((i) => ({ sourceId: i.sourceId, name: i.name, parentId: i.parentId, kind: i.kind, count: i.entries.length, importedAt: state.get(i.sourceId)?.importedAt ?? null, stillInBooth: state.get(i.sourceId)?.stillInBooth ?? false })) });
};

/** POST { pick } → import those playlists (with their folders). */
export const POST: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const pick = Array.isArray(body.pick) ? body.pick.filter((x: unknown): x is string => typeof x === 'string') : [];
  if (!pick.length) throw error(400, 'Pick at least one playlist.');
  // An iTunes import still running can unhook tracks until it ends: import after it (BOO-246).
  await syncSettled('local');
  const items = await read();
  const db = getDb();
  try {
    return json(importPlaylists(db, liveDeps, 'music', items, pick, musicTrackFor(db)));
  } catch (e) {
    if (e instanceof ImportError) throw error(400, `The import stopped and nothing was added: ${e.message}`);
    throw e;
  }
};
