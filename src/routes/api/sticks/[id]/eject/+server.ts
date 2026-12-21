import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { mountedVolume } from '$lib/server/stick/service';
import { jobFor } from '$lib/server/stick/jobs';

/** POST → eject the stick (diskutil). A fake drive (BOOTH_FAKE_VOLUMES) just says yes. */
export const POST: RequestHandler = async ({ params }) => {
  const v = await mountedVolume(getDb(), params.id);
  if (!v) return json({ ok: true });
  const job = jobFor(params.id);
  if (job && (job.state === 'analysing' || job.state === 'syncing' || job.state === 'choosing')) throw error(409, 'a sync is still running');
  if (process.env.BOOTH_FAKE_VOLUMES) return json({ ok: true });
  const p = Bun.spawn(['diskutil', 'eject', v.mountPoint], { stdout: 'ignore', stderr: 'pipe' });
  const code = await p.exited;
  if (code !== 0) return json({ ok: false, reason: (await new Response(p.stderr).text()).trim() || 'the stick is in use' });
  return json({ ok: true });
};
