import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { env } from '$lib/server/env';
import { libraryHub } from '$lib/server/library/hub';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { savedLogin } from '$lib/server/sources/discogs/credentials';
import { dropWatcher } from '$lib/server/sources/local/drop_watcher';
import { boothFolder } from '$lib/server/takeover/runner';
import { tildePath } from '$lib/server/sources/local/music_library';
import { bandcampUsername } from '$lib/server/genres/bandcamp_env';

/** GET → the Your library page's summary: connected sources, open findings per kind, how far moving files has got. */
export const GET: RequestHandler = () => {
  const db = getDb();
  runMigrations(db); // the dev server reloads code without reopening the database
  const booth = boothFolder();
  const drop = dropWatcher().status();
  return json(
    libraryHub(db, {
      itunesXml: env.ITUNES_XML_PATH?.trim() || null,
      rekordboxXml: rekordboxXmlPath(),
      discogs: savedLogin() !== null,
      bandcampUser: bandcampUsername(),
    }, {
      drop: { ...drop, path: tildePath(drop.path) },
      storage: { path: tildePath(booth.path), chosen: booth.chosen, hasFiles: booth.hasFiles },
    }),
  );
};
