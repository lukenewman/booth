import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { chooseFor, jobFor } from '$lib/server/stick/jobs';

/** POST { picks: { [fileId]: 'booth' | 'player' } } → the choose screen's answer to a waiting sync. */
export const POST: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { picks?: unknown };
  const picks = body.picks && typeof body.picks === 'object' ? (body.picks as Record<string, 'booth' | 'player'>) : {};
  const r = chooseFor(params.id, picks);
  if (r === 'not-choosing') throw error(409, 'the sync is not waiting for a choice');
  if (r === 'incomplete') throw error(400, 'every track needs a pick');
  return json({ job: jobFor(params.id) });
};
