import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { cancelSync, startSync } from '$lib/server/stick/jobs';
import { mountedVolume } from '$lib/server/stick/service';

/** POST { confirmTakeover?, clearRekordbox? } → start (or return the running) sync. */
export const POST: RequestHandler = async ({ params, request }) => {
  const v = mountedVolume(params.id);
  if (!v) throw error(409, 'the stick is not plugged in');
  const body = (await request.json().catch(() => ({}))) as { confirmTakeover?: unknown; clearRekordbox?: unknown };
  return json({ job: startSync(getDb(), params.id, v.mountPoint, { confirmTakeover: body.confirmTakeover === true, clearRekordbox: body.clearRekordbox === true }) });
};

/** DELETE → cancel a running sync. */
export const DELETE: RequestHandler = ({ params }) => {
  cancelSync(params.id);
  return json({ ok: true });
};
