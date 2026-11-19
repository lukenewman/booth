import type { RequestHandler } from './$types';
import { desktopDiscogs } from '$lib/server/sources/discogs/api';
import { discogsRelease } from '$lib/server/api/discogs';
import { answerDiscogs } from '$lib/server/api/answer';

export const GET: RequestHandler = async ({ params }) =>
  answerDiscogs(await discogsRelease(desktopDiscogs, params.id));
