import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { editTarget } from '$lib/server/deck/target';
import { clearGridEdit, saveGridEdit, tracksPlaying } from '$lib/server/grid/edits';
import { writeTracksSoon } from '$lib/server/library/ownedWritesLive';
import { normalize, validSpec } from '$lib/deck/gridEdit';
import type { GridSpec } from '$lib/deck/types';

export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { fileId?: string; spec?: GridSpec; kind?: string; base?: string } | null;
	const s = body?.spec;
	if (!s || (body.kind !== 'edited' && body.kind !== 'confirmed')) throw error(400, 'spec and kind required');
	// Compare mode's "Use Booth's / rekordbox's" names the grid it picked; otherwise the edit is on whatever was showing.
	if (body.base !== undefined && body.base !== 'booth' && body.base !== 'rekordbox') throw error(400, 'base must be booth or rekordbox');
	// Normalise first: a client may send a first beat a hair outside [0, period).
	const spec = normalize(Number(s.firstBeatMs), Number(s.firstBeatInBar), Number(s.tempoCenti));
	if (!validSpec(spec)) throw error(400, 'Grid out of range');
	const db = getDb();
	const { file, before } = editTarget(db, params.trackId, body.fileId ?? null);
	saveGridEdit(db, file, spec, body.kind, body.base ?? (before.base?.source === 'rekordbox' ? 'rekordbox' : before.base ? 'booth' : 'none'));
	// The shown tempo and the managed copy's deck field change.
	writeTracksSoon(db, tracksPlaying(db, file.id));
	return json(deckTrack(db, params.trackId, file.id));
};

export const DELETE: RequestHandler = ({ params, url }) => {
	const db = getDb();
	const { file } = editTarget(db, params.trackId, url.searchParams.get('file'));
	clearGridEdit(db, file);
	writeTracksSoon(db, tracksPlaying(db, file.id));
	return json(deckTrack(db, params.trackId, file.id));
};
