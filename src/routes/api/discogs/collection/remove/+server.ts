import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { DiscogsError } from '$lib/server/sources/discogs/api';
import { discogsSource } from '$lib/server/sources/discogs';
import { getDb } from '$lib/server/db';
import {
  checkRemoveBody, discogsRemoveFailure, findInstanceId, releaseNotInLibrary,
} from '$lib/server/api/discogs';
import { answer, answerDiscogs } from '$lib/server/api/answer';

export const DELETE: RequestHandler = async ({ request }) => {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw error(400, 'Invalid JSON body');
  }
  const body = checkRemoveBody(raw);
  if (!body.ok) return answer(body.result);
  const { releaseId, instanceId: hint } = body.value;

  // The desktop removes its own rows too, so it needs the library's link even with an instance id.
  const found = findInstanceId(getDb(), releaseId, hint);
  if (!found.ok) return answer(found.result);
  if (found.entityId === null) return answer(releaseNotInLibrary().result);

  try {
    await discogsSource.removeFromCollection({ entityId: found.entityId, instanceId: String(found.instanceId) });
    return json({ ok: true });
  } catch (e) {
    // Discogs's broken remove endpoint (BOO-37) answers an actionable 503.
    if (e instanceof DiscogsError) return answerDiscogs(discogsRemoveFailure(e));
    throw error(500, { message: 'Unexpected error' });
  }
};
