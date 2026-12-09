import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { expandHome } from '$lib/server/sources/local/music_library';

/** POST { path } → shows a folder in Finder. Only places inside the home folder; the path goes to `open` as an argument, never through a shell. */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { path?: unknown };
  const given = typeof body.path === 'string' ? body.path.trim() : '';
  if (!given) return json({ error: 'No folder given.' }, { status: 400 });
  const path = resolve(expandHome(given));
  const rel = relative(homedir(), path);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return json({ error: 'Booth only opens folders inside your home folder.' }, { status: 400 });
  if (process.platform !== 'darwin') return json({ error: 'Showing a folder only works on a Mac.' }, { status: 400 });
  if (!existsSync(path)) return json({ error: 'That folder isn’t there yet.' }, { status: 404 });
  const p = spawn('open', [path], { stdio: 'ignore', detached: true });
  p.on('error', () => {});
  p.unref();
  return json({ ok: true });
};
