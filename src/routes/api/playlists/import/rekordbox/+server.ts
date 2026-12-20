import { error, json } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { ImportError, importState } from '$lib/server/library/playlistImport';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { bringPlaylistTracks, copiedPlaylists, copyPlaylists, importFinished } from '$lib/server/library/rekordboxJob';
import { readRekordboxPlaylists } from '$lib/server/library/rekordboxPlaylists';
import { syncSettled } from '$lib/server/library/sync_run';

function connected(): string {
  const path = rekordboxXmlPath();
  if (!path) throw error(400, 'Booth isn’t connected to rekordbox yet.');
  return path;
}

function exported(path: string) {
  try { return readRekordboxPlaylists(readFileSync(path, 'utf8')); } catch { throw error(400, `Booth couldn’t read the rekordbox collection export at ${path}. Export it again from rekordbox (File → Export Collection in xml format).`); }
}

/**
 * GET → rekordbox's playlists and folders, with what was imported before: those in Booth's copy, or in the
 * export with `?from=export` (the import dialog) and before the first import. `?probe=1` → whether rekordbox is connected.
 */
export const GET: RequestHandler = ({ url }) => {
  if (url.searchParams.get('probe')) return json({ connected: !!rekordboxXmlPath() });
  const path = connected();
  const items = (url.searchParams.get('from') === 'export' ? null : copiedPlaylists()) ?? exported(path);
  const state = importState(getDb(), 'rekordbox', items);
  return json({ items: items.map((i) => ({ sourceId: i.sourceId, name: i.name, parentId: i.parentId, kind: i.kind, count: i.entries.length, importedAt: state.get(i.sourceId)?.importedAt ?? null, stillInBooth: state.get(i.sourceId)?.stillInBooth ?? false })) });
};

/** POST { pick } → import those playlists (with their folders) from Booth's copy, their missing tracks first. 409 before the first import. */
export const POST: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const pick = Array.isArray(body.pick) ? body.pick.filter((x: unknown): x is string => typeof x === 'string') : [];
  if (!pick.length) throw error(400, 'Pick at least one playlist.');
  const path = connected();
  const db = getDb();
  // A library sync still running can unhook tracks until it ends: import after it (BOO-246).
  await importFinished(db);
  await syncSettled('local');
  const items = copiedPlaylists();
  if (!items) return json({ problem: 'not_imported', message: 'Import from rekordbox first, then bring its playlists over.' }, { status: 409 });
  try { await bringPlaylistTracks(db, path, pick); } catch (e) {
    throw error(400, `Booth couldn’t bring in those playlists’ tracks, so nothing was imported: ${(e as Error).message}`);
  }
  try {
    return json(copyPlaylists(db, items, pick));
  } catch (e) {
    if (e instanceof ImportError) throw error(400, `The import stopped and nothing was added: ${e.message}`);
    throw e;
  }
};
