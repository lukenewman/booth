import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';

export const GET: RequestHandler = ({ params, url }) => {
	const d = deckTrack(getDb(), params.trackId, url.searchParams.get('file') ?? undefined);
	if (!d) throw error(404, 'Track not found');
	return json(d);
};
