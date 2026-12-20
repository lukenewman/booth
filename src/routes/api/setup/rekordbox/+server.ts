import { json } from '@sveltejs/kit';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { expandHome, tildePath } from '$lib/server/sources/local/music_library';
import { checkRekordboxXml, clearRekordboxFacts, defaultRekordboxXmlPath, lastRekordboxImport } from '$lib/server/library/rekordbox';
import { forgetImport } from '$lib/server/library/rekordboxJob';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';

/**
 * GET → { path, last, suggested, canChooseFile }: the connected export (or null), the last
 * import's counts, the standard location when a file is there, and whether a native Open dialog is.
 */
const mtimeOf = (path: string) => {
  try { return statSync(path).mtime.toISOString(); } catch { return null; }
};

export const GET: RequestHandler = () => {
  const path = rekordboxXmlPath();
  const fallback = defaultRekordboxXmlPath(homedir());
  const suggested = !path && mtimeOf(fallback) ? tildePath(fallback) : null;
  const last = path ? lastRekordboxImport(getDb()) : null;
  return json({
    path: path ? tildePath(path) : null,
    modifiedAt: path ? mtimeOf(path) : null,
    last: last ? { ...last, path: tildePath(last.path) } : null,
    suggested,
    canChooseFile: !!globalThis.__boothDesktop,
  });
};

/**
 * POST { path? } → check the export (the standard location when no path is
 * given) and save it. Nothing is read until you import (POST /api/rekordbox/import).
 * 200 { path, trackCount } or 400 { problem, path }.
 */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { path?: unknown };
  const given = typeof body.path === 'string' ? body.path.trim() : '';
  if (/[\r\n]/.test(given)) return json({ problem: 'not_an_export', path: given }, { status: 400 });
  const check = checkRekordboxXml(given ? expandHome(given) : defaultRekordboxXmlPath(homedir()));
  if (!check.ok) return json({ problem: check.problem, path: tildePath(check.path) }, { status: 400 });

  writeSetting('REKORDBOX_XML_PATH', check.path);
  setEnv('REKORDBOX_XML_PATH', check.path);
  return json({ path: tildePath(check.path), trackCount: check.trackCount });
};

/** DELETE → disconnect: forget the export and take rekordbox's facts off every track. Its tracks stay: Booth keeps its copy. */
export const DELETE: RequestHandler = async () => {
  // One still running would put the facts back.
  await forgetImport(getDb());
  writeSetting('REKORDBOX_XML_PATH', '');
  setEnv('REKORDBOX_XML_PATH', '');
  const cleared = clearRekordboxFacts(getDb());
  return json({ disconnected: true, cleared });
};
