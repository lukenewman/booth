import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env, setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import {
  checkMusicXml,
  expandHome,
  findMusicXml,
  tildePath,
} from '$lib/server/sources/local/music_library';
import {
  anotherLibraryMessage,
  isLiveSnapshot,
  liveReadProgress,
  looksLikeAnotherLibrary,
  musicHelperPath,
  overlapWithImported,
  readLiveLibrary,
} from '$lib/server/sources/local/music_live';
import { getDb } from '$lib/server/db';
import { readScope } from '$lib/server/sources/local/itunes_scope';

/**
 * GET → { status: 'connected', path, live, liveAvailable, unpicked } | { status:
 * 'not_connected', nudgeDismissed, canChooseFile, liveAvailable }. `live`:
 * Booth reads the Music app's library itself (BOO-259) rather than an export.
 * `unpicked`: only some playlists' tracks are to come in, and none were picked yet (BOO-324).
 * `reading`: how far a read under way has got. `interrupted`: Booth was closed while
 * reading the library for a first connect, so that connect can be carried on; `scope` is what it was bringing.
 * Never reads the library: doing so can raise a macOS prompt, which must
 * follow a click, not a page load.
 */
export const GET: RequestHandler = () => {
  const liveAvailable = !!musicHelperPath();
  if (env.ITUNES_XML_PATH) {
    const scope = readScope();
    return json({ unpicked: scope.kind === 'playlists' && !scope.ids.length, status: 'connected', path: tildePath(env.ITUNES_XML_PATH), live: isLiveSnapshot(env.ITUNES_XML_PATH), liveAvailable });
  }
  return json({
    status: 'not_connected',
    nudgeDismissed: env.BOOTH_MUSIC_NUDGE_DISMISSED === '1',
    canChooseFile: !!globalThis.__boothDesktop,
    liveAvailable,
    reading: liveReadProgress(),
    interrupted: env.ITUNES_CONNECTING === '1',
    scope: readScope().kind,
  });
};

/** Remembered across a quit: reading the library can take minutes, with nothing else saved until it's done. */
function connecting(on: boolean) {
  if ((env.ITUNES_CONNECTING === '1') === on) return;
  writeSetting('ITUNES_CONNECTING', on ? '1' : '');
  setEnv('ITUNES_CONNECTING', on ? '1' : '');
}

/**
 * POST { path? , live? } → choose the library and use it from now on, saved to
 * the settings file, no restart. With a path, that export. Without one, the
 * Music app's library read live, else an export in the standard locations;
 * `live: true` reads live or fails, for switching from an export.
 * 200 { path, trackCount, modifiedAt, savedTo, live } or
 * 400 { problem: 'missing' | 'no_permission' | 'not_a_library' | 'unreadable' | 'another_library', path?, message? }.
 * The caller starts the import itself, so it can show its progress.
 */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { path?: unknown; live?: unknown };
  const given = typeof body.path === 'string' ? body.path.trim() : '';
  const liveOnly = body.live === true;
  // The path becomes one line of the settings file.
  if (/[\r\n]/.test(given)) {
    return json({ problem: 'not_a_library', path: given }, { status: 400 });
  }

  if (!given) {
    if (!liveOnly) connecting(true);
    const live = await readLiveLibrary().finally(() => connecting(false));
    if (live.ok) {
      // Switching from an export: the library open in Music must be the one imported.
      const overlap = overlapWithImported(getDb(), live.path);
      if (looksLikeAnotherLibrary(overlap)) {
        return json({ problem: 'another_library', message: anotherLibraryMessage(overlap) }, { status: 400 });
      }
      const savedTo = writeSetting('ITUNES_XML_PATH', live.path);
      setEnv('ITUNES_XML_PATH', live.path);
      return json({ path: tildePath(live.path), trackCount: live.trackCount, modifiedAt: new Date().toISOString(), savedTo: tildePath(savedTo), live: true });
    }
    if (liveOnly || live.problem === 'unreadable') {
      // A file found now could be a frozen export; say what went wrong instead, unless there's one to fall back on.
      const found = liveOnly ? null : findMusicXml();
      if (!found?.ok) return json({ problem: 'unreadable', message: live.message }, { status: 400 });
    }
  }

  const check = given ? checkMusicXml(expandHome(given)) : findMusicXml();
  if (!check.ok) {
    return json({ problem: check.problem, path: tildePath(check.path) }, { status: 400 });
  }

  const savedTo = writeSetting('ITUNES_XML_PATH', check.path);
  setEnv('ITUNES_XML_PATH', check.path);
  return json({
    path: tildePath(check.path),
    trackCount: check.trackCount,
    modifiedAt: check.modifiedAt,
    savedTo: tildePath(savedTo),
    live: false,
  });
};
