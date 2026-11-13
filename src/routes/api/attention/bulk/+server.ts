import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { settleAllOfKind, type FindingKind } from '$lib/server/library/findings';

const KINDS: FindingKind[] = ['missing', 'duplicate', 'unsupported', 'takeover'];

export const POST: RequestHandler = async ({ request }) => {
  const { kind, ids } = (await request.json()) as { kind: FindingKind; ids?: string[] };
  if (!KINDS.includes(kind)) throw error(400, `unknown kind: ${kind}`);
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))) throw error(400, 'ids must be a list of finding ids');
  return json({ settled: settleAllOfKind(getDb(), kind, ids) });
};
