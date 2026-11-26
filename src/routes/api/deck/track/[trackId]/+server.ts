import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { wantSoon } from '$lib/server/deck/priority';

export const GET: RequestHandler = ({ params, url }) => {
	const d = deckTrack(getDb(), params.trackId, url.searchParams.get('file') ?? undefined);
	if (!d) throw error(404, 'Track not found');
	if (d.status === 'pending' && d.fileId) wantSoon(d.fileId);
	return json(d);
};
