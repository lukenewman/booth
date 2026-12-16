import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { mapPlaces, placeLogs, readRestoreState, stagePendingSwap, stagingPath, writeRestoreState } from '$lib/server/cloudBackup/newMac';
import { liveDbPath, liveLogs, liveRestoreDir } from '$lib/server/cloudBackup/newMacLive';

/**
 * POST { places: { [name]: path } } → put the prepared library's places where chosen, and make it
 * this Mac's library at the next start, when its files start coming back. The desktop app restarts
 * itself: { relaunching: true }; otherwise { relaunching: false } and Booth must be reopened.
 * 409 not_prepared; 409 { error } when a place can't go where chosen or this Mac has a library.
 */
export const POST: RequestHandler = async ({ request }) => {
  const dir = liveRestoreDir();
  const st = readRestoreState(dir);
  if (st?.phase !== 'prepared') return json({ error: 'not_prepared' }, { status: 409 });
  const body = (await request.json().catch(() => ({}))) as { places?: unknown };
  const places = body.places && typeof body.places === 'object' ? Object.fromEntries(Object.entries(body.places as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {};
  try {
    const { settings } = mapPlaces(stagingPath(dir), places);
    stagePendingSwap(stagingPath(dir), liveDbPath());
    for (const [k, v] of Object.entries(settings)) {
      writeSetting(k, v);
      setEnv(k, v);
    }
    // The settings file isn't in the backup: without this the restored library would reopen in the first run.
    writeSetting('BOOTH_FIRST_RUN', 'done');
    setEnv('BOOTH_FIRST_RUN', 'done');
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, { status: 409 });
  }
  placeLogs(dir, liveLogs());
  writeRestoreState(dir, { ...st, phase: 'files', places });
  const desktop = globalThis.__boothDesktop;
  if (desktop?.relaunch) {
    setTimeout(() => desktop.relaunch!(), 500);
    return json({ relaunching: true });
  }
  return json({ relaunching: false });
};
