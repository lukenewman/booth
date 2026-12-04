import { error, json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { nextDisagreeing, saveVerdict, tally, verdictFor, VERDICTS, type Verdict } from '$lib/server/grid/verdicts';

/** Dev only (BOO-211): GET ?track= → { verdict }, ?next=1 → { trackId }, ?tally=1 → the tally. */
export const GET: RequestHandler = ({ url }) => {
	if (!dev) error(404, 'Not found');
	const db = getDb();
	if (url.searchParams.get('next')) return json({ trackId: nextDisagreeing(db) });
	if (url.searchParams.get('tally')) return json(tally(db));
	const track = url.searchParams.get('track');
	if (!track) error(400, 'track, next or tally');
	return json({ verdict: verdictFor(db, track) });
};

/** POST { trackId, verdict } → saved. */
export const POST: RequestHandler = async ({ request }) => {
	if (!dev) error(404, 'Not found');
	const body = (await request.json().catch(() => null)) as { trackId?: unknown; verdict?: unknown } | null;
	if (typeof body?.trackId !== 'string' || !VERDICTS.includes(body.verdict as Verdict)) error(400, 'trackId and verdict');
	try {
		saveVerdict(getDb(), body.trackId, body.verdict as Verdict);
	} catch (e) {
		error(409, e instanceof Error ? e.message : String(e));
	}
	return json({ verdict: body.verdict });
};
