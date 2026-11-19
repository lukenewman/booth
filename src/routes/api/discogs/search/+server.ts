import type { RequestHandler } from './$types';
import { desktopDiscogs } from '$lib/server/sources/discogs/api';
import { discogsSearch } from '$lib/server/api/discogs';
import { answerDiscogs } from '$lib/server/api/answer';

export const GET: RequestHandler = async ({ url }) => answerDiscogs(await discogsSearch(desktopDiscogs, url));
