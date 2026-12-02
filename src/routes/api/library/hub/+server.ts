import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMigrations } from '$lib/server/db/migrate';
import { env } from '$lib/server/env';
import { libraryHub } from '$lib/server/library/hub';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { bandcampUsername } from '$lib/server/genres/bandcamp_env';

/** GET → the Your library page's summary: connected sources, open findings per kind, how far moving files has got. */
export const GET: RequestHandler = () => {
  const db = getDb();
  runMigrations(db); // the dev server reloads code without reopening the database
  return json(
    libraryHub(db, {
      itunesXml: env.ITUNES_XML_PATH?.trim() || null,
      rekordboxXml: rekordboxXmlPath(),
      discogsToken: !!env.DISCOGS_TOKEN?.trim(),
      bandcampUser: bandcampUsername(),
    }),
  );
};
