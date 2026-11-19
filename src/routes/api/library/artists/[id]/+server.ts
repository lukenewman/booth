import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { answer } from '$lib/server/api/answer';
import { readArtistDetail } from '$lib/server/api/reads';

export const GET: RequestHandler = async ({ params }) => answer(readArtistDetail(getDb(), params.id));
