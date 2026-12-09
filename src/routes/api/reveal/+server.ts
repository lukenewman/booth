import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { spawn } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { expandHome } from '$lib/server/sources/local/music_library';

/** POST { path } → shows a folder in Finder. Only places inside the home folder; the path goes to `open -a Finder` as an argument, so a bundle folder never launches, never through a shell. */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { path?: unknown };
  const given = typeof body.path === 'string' ? body.path.trim() : '';
  if (!given) return json({ error: 'No folder given.' }, { status: 400 });
  let path: string;
  try {
    path = realpathSync(resolve(expandHome(given)));
  } catch {
    return json({ error: 'That folder isn’t there yet.' }, { status: 404 });
  }
  const rel = relative(realpathSync(homedir()), path);
  if (rel === '' || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return json({ error: 'Booth only opens folders inside your home folder.' }, { status: 400 });
  if (!statSync(path).isDirectory() || path.endsWith('.app')) return json({ error: 'Booth only opens plain folders.' }, { status: 400 });
  if (process.platform !== 'darwin') return json({ error: 'Showing a folder only works on a Mac.' }, { status: 400 });
  const p = spawn('open', ['-a', 'Finder', path], { stdio: 'ignore', detached: true });
  p.on('error', () => {});
  p.unref();
  return json({ ok: true });
};
