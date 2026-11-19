import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { answer } from '$lib/server/api/answer';
import { readAttention } from '$lib/server/api/reads';

export const GET: RequestHandler = async ({ url }) => answer(readAttention(getDb(), url));
