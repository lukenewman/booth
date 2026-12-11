import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { env } from '$lib/server/env';
import { getDb } from '$lib/server/db';
import { audioFingerprint } from '$lib/server/library/fingerprint';
import { LocateError, locateMissingFile, locateTarget, pointMusicAt } from '$lib/server/library/locate';
import { runFreshSync } from '$lib/server/library/sync_run';
import { osascriptMusic } from '$lib/server/handover/music';
import { pickFile, PickError } from '$lib/server/pickFolder';
import { resolvedInboxRoot, resolvedLibraryRoot } from '$lib/server/sources/local/ingest_env';

/** The closest folder of `path` that still exists, for the chooser to open in. */
function nearestFolder(path: string): string | undefined {
  for (let d = dirname(path); d && d !== '/'; d = dirname(d)) if (existsSync(d)) return d;
  return undefined;
}

/**
 * POST { path?, anyway? } → point Booth at a missing file (BOO-262).
 * Without `path` the Mac's file chooser opens; `{ cancelled: true }` if closed.
 * 409 `{ different, path }` when the picked file's audio isn't what Booth had:
 * send it again with `anyway` to use it.
 * → `{ ok, music }`: 'pointed' (Music.app now plays it there too), 'unlisted'
 * (Music.app doesn't list it), 'skipped' (a test build), or why Music.app said no.
 */
export const POST: RequestHandler = async ({ params, request }) => {
  const db = getDb();
  const body = (await request.json().catch(() => ({}))) as { path?: unknown; anyway?: unknown };
  let path = typeof body.path === 'string' && body.path ? body.path : null;
  try {
    if (!path) {
      const target = locateTarget(db, params.id);
      path = await pickFile('Where is this file now?', nearestFolder(target.path));
      if (!path) return json({ cancelled: true });
    }
    const r = await locateMissingFile(db, params.id, {
      path,
      anyway: body.anyway === true,
      fingerprint: audioFingerprint,
      boothRoots: [resolvedLibraryRoot(), resolvedInboxRoot()],
    });
    // Music.app first, so the sync after reads a library that agrees.
    let music = 'unlisted';
    if (r.musicId) {
      // The test build may read the real Music library: never change it from there.
      music = env.BOOTH_SANDBOX === '1' ? 'skipped' : ((await pointMusicAt(osascriptMusic(), r.musicId, r.to)) ?? 'pointed');
    }
    await runFreshSync(db, 'local');
    return json({ ok: true, music });
  } catch (e) {
    if (e instanceof LocateError) return json({ error: e.message, different: e.code === 'different', path }, { status: e.code === 'different' ? 409 : 400 });
    if (e instanceof PickError) return json({ error: e.message }, { status: 400 });
    throw e;
  }
};
