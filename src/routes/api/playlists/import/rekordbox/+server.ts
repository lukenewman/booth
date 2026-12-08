import { error, json } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { liveDeps } from '$lib/server/edits/live';
import { ImportError, importPlaylists, importState } from '$lib/server/library/playlistImport';
import { trackIdsByPath } from '$lib/server/library/rekordbox';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { readRekordboxPlaylists } from '$lib/server/library/rekordboxPlaylists';
import { syncSettled } from '$lib/server/library/sync_run';

function read() {
  const path = rekordboxXmlPath();
  if (!path) throw error(400, 'Booth isn’t connected to rekordbox yet.');
  try { return readRekordboxPlaylists(readFileSync(path, 'utf8')); } catch { throw error(400, `Booth couldn’t read the rekordbox collection export at ${path}. Export it again from rekordbox (File → Export Collection in xml format).`); }
}

/** GET → rekordbox's playlists and folders, with what was imported before. `?probe=1` → whether rekordbox is connected. */
export const GET: RequestHandler = ({ url }) => {
  if (url.searchParams.get('probe')) return json({ connected: !!rekordboxXmlPath() });
  const items = read();
  const state = importState(getDb(), 'rekordbox', items);
  return json({ items: items.map((i) => ({ sourceId: i.sourceId, name: i.name, parentId: i.parentId, kind: i.kind, count: i.entries.length, importedAt: state.get(i.sourceId)?.importedAt ?? null, stillInBooth: state.get(i.sourceId)?.stillInBooth ?? false })) });
};

/** POST { pick } → import those playlists (with their folders). */
export const POST: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const pick = Array.isArray(body.pick) ? body.pick.filter((x: unknown): x is string => typeof x === 'string') : [];
  if (!pick.length) throw error(400, 'Pick at least one playlist.');
  // A library sync still running can unhook tracks until it ends: import after it (BOO-246).
  await syncSettled('local');
  const db = getDb();
  const byPath = trackIdsByPath(db);
  try {
    return json(importPlaylists(db, liveDeps, 'rekordbox', read(), pick, (key) => (key ? byPath.get(key) ?? null : null)));
  } catch (e) {
    if (e instanceof ImportError) throw error(400, `The import stopped and nothing was added: ${e.message}`);
    throw e;
  }
};
