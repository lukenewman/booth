import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { editTarget } from '$lib/server/deck/target';
import { clearBoothCues, saveBoothCues } from '$lib/server/grid/cues';
import { tracksPlaying } from '$lib/server/grid/edits';
import { restoreImportedCues } from '$lib/server/grid/importCues';
import { writeTracksSoon } from '$lib/server/library/ownedWritesLive';
import { validCues } from '$lib/deck/cueEdit';

/** Booth's whole cue set for the file. The first save is the copy-over: the client sends what it showed (rekordbox's, on the decoded-audio clock) with your change. */
export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { fileId?: string; cues?: unknown } | null;
	if (!body || !validCues(body.cues)) throw error(400, 'cues out of range');
	const db = getDb();
	const { file } = editTarget(db, params.trackId, body.fileId ?? null);
	const r = (x: number) => Math.round(x * 10) / 10;
	saveBoothCues(db, file, body.cues.map((c) => ({ num: c.num, ms: r(c.ms), name: c.name.trim(), rgb: c.rgb, ...(c.end !== undefined ? { end: r(c.end) } : {}) })));
	writeTracksSoon(db, tracksPlaying(db, file.id));
	return json(deckTrack(db, params.trackId, file.id));
};

/** Undoing the first edit: your set goes and rekordbox's cues show again (its imported set, when the import choices bring cues). */
export const DELETE: RequestHandler = ({ params, url }) => {
	const db = getDb();
	const { file } = editTarget(db, params.trackId, url.searchParams.get('file'));
	db.transaction(() => {
		clearBoothCues(db, file);
		restoreImportedCues(db, file, tracksPlaying(db, file.id));
	})();
	writeTracksSoon(db, tracksPlaying(db, file.id));
	return json(deckTrack(db, params.trackId, file.id));
};
