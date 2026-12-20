import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { previewTracks } from '$lib/server/library/rekordboxJob';
import { asBring, connectedExport, unreadable } from '$lib/server/library/rekordboxRequest';

/** POST { bring } → which tracks importing the export with that choice would bring in and take out. Changes nothing. */
export const POST: RequestHandler = async ({ request }) => {
	const bring = asBring(((await request.json().catch(() => null)) as { bring?: unknown } | null)?.bring);
	if (!bring) return json({ problem: 'bad_request' }, { status: 400 });
	const path = connectedExport();
	if (typeof path !== 'string') return path;
	try {
		return json(previewTracks(getDb(), path, bring));
	} catch (e) {
		console.warn('[rekordbox] previewing the import failed:', e);
		return unreadable(path);
	}
};
