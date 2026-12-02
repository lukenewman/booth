import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { env } from '$lib/server/env';
import { runMigrations } from '$lib/server/db/migrate';
import { handBack, handOver, HandoverError } from '$lib/server/handover/engine';
import { osascriptMusic } from '$lib/server/handover/music';
import { handoverState } from '$lib/server/handover/status';
import { resolvedKeptRoot, resolvedLibraryRoot } from '$lib/server/sources/local/ingest_env';
import { tildePath } from '$lib/server/sources/local/music_library';
import { isTakeoverRunning } from '$lib/server/takeover/runner';

/** GET → whether this release is handed over, since when, and where rekordbox stands. */
export const GET: RequestHandler = ({ params }) => {
  const db = getDb();
  runMigrations(db);
  return json({ ...handoverState(db, params.id), keptFolder: tildePath(resolvedKeptRoot()), boothFolder: tildePath(resolvedLibraryRoot()) });
};

/** The sandbox app (scripts/sandbox.ts) reads the real Music library, so it must never repoint it. */
const sandboxRefusal = () => json({ error: 'Hand-over is off in the sandbox app: it would change your real Music library.' }, { status: 409 });

/** POST → hand over: the Music app on Booth's copies, the originals into the kept folder. */
export const POST: RequestHandler = async ({ params }) => {
  if (env.BOOTH_SANDBOX === '1') return sandboxRefusal();
  if (isTakeoverRunning()) return json({ error: 'Wait for the copying to finish, or stop it.' }, { status: 409 });
  try {
    const r = await handOver(getDb(), { music: osascriptMusic() }, params.id, { root: resolvedLibraryRoot(), keptRoot: resolvedKeptRoot() });
    return json(r);
  } catch (e) {
    if (e instanceof HandoverError) return json({ error: e.message }, { status: 400 });
    throw e;
  }
};

/** DELETE → hand back: the originals return, the Music app points at them again. */
export const DELETE: RequestHandler = async ({ params }) => {
  if (env.BOOTH_SANDBOX === '1') return sandboxRefusal();
  try {
    return json(await handBack(getDb(), { music: osascriptMusic() }, params.id));
  } catch (e) {
    if (e instanceof HandoverError) return json({ error: e.message }, { status: 400 });
    throw e;
  }
};
