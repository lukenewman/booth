import type { RequestHandler } from './$types';
import { getSource } from '$lib/server/sources/registry';
import { getDb } from '$lib/server/db';
import { answer } from '$lib/server/api/answer';
import { readSyncRuns } from '$lib/server/api/reads';

export const GET: RequestHandler = async ({ params, url }) =>
  answer(readSyncRuns(getDb(), params.id, url, !!getSource(params.id)));
