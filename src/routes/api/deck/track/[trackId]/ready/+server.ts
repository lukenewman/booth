import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { readyTarget } from '$lib/server/deck/target';
import { clearReady, markReady } from '$lib/server/grid/ready';

export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { fileId?: string } | null;
	const db = getDb();
	const { file } = readyTarget(db, params.trackId, body?.fileId ?? null);
	markReady(db, file);
	return json(deckTrack(db, params.trackId, file.id));
};

export const DELETE: RequestHandler = ({ params, url }) => {
	const db = getDb();
	const { file } = readyTarget(db, params.trackId, url.searchParams.get('file'));
	clearReady(db, file);
	return json(deckTrack(db, params.trackId, file.id));
};
