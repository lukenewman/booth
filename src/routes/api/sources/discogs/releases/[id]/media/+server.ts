import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { desktopDiscogs } from '$lib/server/sources/discogs/api';
import { discogsReleaseMedia } from '$lib/server/api/discogs';
import { answer } from '$lib/server/api/answer';

export const GET: RequestHandler = async ({ params }) =>
  answer(await discogsReleaseMedia(desktopDiscogs, getDb(), params.id));
