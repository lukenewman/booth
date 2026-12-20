import { json } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import type { RequestHandler } from './$types';
import { NOTE_KEYS, type NoteKey } from '$lib/firstRun';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { env, setEnv } from '$lib/server/env';
import { bandcampUsername } from '$lib/server/genres/bandcamp_env';
import { dismissNote, finishFirstRun, firstRunView, type FirstRunDeps } from '$lib/server/library/firstRun';
import { importEver } from '$lib/server/library/rekordboxJob';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { syncInFlight } from '$lib/server/library/sync_run';
import { writeSetting } from '$lib/server/settings';
import { savedLogin } from '$lib/server/sources/discogs/credentials';

const deps = (db: Database): FirstRunDeps => ({
  connected: {
    itunes: !!env.ITUNES_XML_PATH?.trim(),
    discogs: savedLogin() !== null,
    other: !!rekordboxXmlPath() || !!bandcampUsername(),
  },
  rekordbox: importEver(db),
  syncing: (sourceId) => !!syncInFlight(sourceId),
  read: (key) => env[key]?.trim() || undefined,
  write: (key, value) => {
    writeSetting(key, value);
    setEnv(key, value);
  },
});

/** GET → FirstRunView: which step of the first run this is, and what's arriving. Reads no library. */
export const GET: RequestHandler = () => {
  const db = getDb();
  runMigrations(db); // the dev server reloads code without reopening the database
  return json(firstRunView(db, deps(db)));
};

/**
 * POST { action: 'finish' } → the first run is over; 409 { error: 'not_ready' } while Continue is closed.
 * POST { dismiss: note } → that first-visit note is gone for good; 400 for one that doesn't exist.
 * Both answer with the new view.
 */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => null)) as { action?: unknown; dismiss?: unknown } | null;
  const db = getDb();
  if (body?.action === 'finish') {
    if (!finishFirstRun(db, deps(db))) return json({ error: 'not_ready' }, { status: 409 });
  } else if (NOTE_KEYS.includes(body?.dismiss as NoteKey)) {
    dismissNote(body!.dismiss as NoteKey, deps(db));
  } else {
    return json({ error: 'unknown_request' }, { status: 400 });
  }
  return json(firstRunView(db, deps(db)));
};
