import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { ulid } from 'ulid';
import { parseTarget } from '$lib/server/library/playlists';
import { answer } from '$lib/server/api/answer';
import { readPlaylists } from '$lib/server/api/reads';
import { applyLocal } from '$lib/server/edits/live';
import { validateRule, type SmartRule } from '$lib/smartRule';

export const GET: RequestHandler = async () => answer(readPlaylists(getDb()));

export const POST: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw error(400, 'name required');
  const target = parseTarget(body.targetMinutes);
  if (target === 'invalid') throw error(400, 'targetMinutes must be a positive integer or null');
  let rule: SmartRule | null = null;
  if (body.rule !== undefined && body.rule !== null) {
    rule = validateRule(body.rule);
    if (!rule) throw error(400, 'invalid rule');
  }
  const created = applyLocal(getDb(), {
    type: 'playlist.create', playlistId: ulid(), unsortedId: ulid(), name, targetMinutes: target ?? null, rule,
  });
  return json(created, { status: 201 });
};
