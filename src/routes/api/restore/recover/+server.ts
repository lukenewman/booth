import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { env, setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { cloudConfig } from '$lib/server/cloud/config';
import { keystore, resetCloudBackupState } from '$lib/server/cloudBackup/live';
import { recoverOnThisMac } from '$lib/server/cloudBackup/detached';

/**
 * POST { url, code } → sign this Mac in to a Booth Cloud with a recovery code and unlock the
 * backup's key onto it. The Mac is saved as connected but detached: it reads the backup and
 * doesn't sync or back up until "This is my Mac now". 200 { ok: true }; 403 wrong_code (also a
 * code from before backup was on); 409 no_backup; 409 already_connected; 400 malformed url;
 * 502 unreachable.
 */
export const POST: RequestHandler = async ({ request }) => {
  const existing = cloudConfig();
  if (existing && !existing.detached) return json({ error: 'already_connected' }, { status: 409 });
  const body = (await request.json().catch(() => ({}))) as { url?: unknown; code?: unknown };
  const url = typeof body.url === 'string' ? body.url.trim().replace(/\/+$/, '') : '';
  let parsed: URL | null = null;
  try { parsed = new URL(url); } catch { /* malformed */ }
  // The URL lands in the settings file, one line per key: nothing but a plain http(s) origin and path.
  if (!parsed || !/^https?:$/.test(parsed.protocol) || /\s/.test(url)) return json({ error: 'malformed url' }, { status: 400 });
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!code) return json({ error: 'wrong_code' }, { status: 403 });

  const r = await recoverOnThisMac({
    url, code,
    deviceName: hostname().replace(/\.local$/, '') || 'Mac',
    keystore: keystore(),
    dataDir: dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db')),
    save: (settings) => {
      for (const [k, v] of Object.entries(settings)) {
        writeSetting(k, v);
        setEnv(k, v);
      }
    },
  });
  resetCloudBackupState();
  if (r.ok) return json({ ok: true });
  const status = r.error === 'wrong_code' ? 403 : r.error === 'unreachable' ? 502 : 409;
  return json({ error: r.error }, { status });
};
