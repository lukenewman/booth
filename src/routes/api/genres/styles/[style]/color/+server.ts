import { json, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

/** PUT { slot } → pin a style to a palette slot. 400 for a slot outside the palette. */
export const PUT: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { slot?: unknown };
  const slot = typeof body.slot === 'number' ? body.slot : NaN;
  try {
    return json(applyLocal(getDb(), { type: 'style.color', style: params.style.trim(), slot }));
  } catch (e) {
    if (isHttpError(e)) return json({ error: e.body.message }, { status: e.status });
    throw e;
  }
};
