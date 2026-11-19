import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { answer } from '$lib/server/api/answer';
import { readTrackDetail } from '$lib/server/api/reads';

export const GET: RequestHandler = async ({ params }) => answer(readTrackDetail(getDb(), params.id));
