import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { clearGridEdit, fileBelongsTo, playingFile, saveGridEdit } from '$lib/server/grid/edits';
import { normalize, validSpec } from '$lib/deck/gridEdit';
import type { GridSpec } from '$lib/deck/types';

function target(trackId: string, fileId: string | null) {
	const db = getDb();
	if (!fileId || !fileBelongsTo(db, trackId, fileId)) throw error(404, 'Not this track’s file');
	const before = deckTrack(db, trackId, fileId);
	if (!before) throw error(404, 'Track not found');
	if (!before.editable) throw error(409, 'Grid editing is off for this file');
	return { db, file: playingFile(db, trackId, fileId)!, before };
}

export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { fileId?: string; spec?: GridSpec; kind?: string } | null;
	const s = body?.spec;
	if (!s || (body.kind !== 'edited' && body.kind !== 'confirmed')) throw error(400, 'spec and kind required');
	// Normalise first: a client may send a first beat a hair outside [0, period).
	const spec = normalize(Number(s.firstBeatMs), Number(s.firstBeatInBar), Number(s.tempoCenti));
	if (!validSpec(spec)) throw error(400, 'Grid out of range');
	const { db, file, before } = target(params.trackId, body.fileId ?? null);
	saveGridEdit(db, file, spec, body.kind, before.base?.source === 'rekordbox' ? 'rekordbox' : before.base ? 'booth' : 'none');
	return json(deckTrack(db, params.trackId, file.id));
};

export const DELETE: RequestHandler = ({ params, url }) => {
	const { db, file } = target(params.trackId, url.searchParams.get('file'));
	clearGridEdit(db, file);
	return json(deckTrack(db, params.trackId, file.id));
};
