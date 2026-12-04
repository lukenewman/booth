import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { checkRekordboxXml } from '$lib/server/library/rekordbox';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { previewRekordboxImport, runRekordboxImport, UnreadableExport } from '$lib/server/library/rekordboxImport';
import { tildePath } from '$lib/server/sources/local/music_library';

/** The connected export, checked: a path, or a Response to send back. */
function connectedExport(): string | Response {
	const path = rekordboxXmlPath();
	if (!path) return json({ problem: 'not_connected' }, { status: 409 });
	const check = checkRekordboxXml(path);
	if (!check.ok) return json({ problem: check.problem, path: tildePath(check.path) }, { status: 400 });
	return path;
}

const unreadable = (path: string) => json({ problem: 'not_an_export', path: tildePath(path) }, { status: 400 });

/** GET → what an import would change, and the choices to prefill. 409 not connected; 400 { problem, path } for a bad export. */
export const GET: RequestHandler = () => {
	const path = connectedExport();
	if (typeof path !== 'string') return path;
	try {
		const p = previewRekordboxImport(getDb(), path);
		return json({ ...p, path: tildePath(p.path) });
	} catch {
		return unreadable(path);
	}
};

/** POST { grids, cues, cuesGrid } → import with those choices; the run's summary. */
export const POST: RequestHandler = async ({ request }) => {
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	const { grids, cues, cuesGrid } = body ?? {};
	if (typeof grids !== 'boolean' || typeof cues !== 'boolean' || typeof cuesGrid !== 'boolean') {
		return json({ problem: 'bad_request' }, { status: 400 });
	}
	const path = connectedExport();
	if (typeof path !== 'string') return path;
	let summary;
	try {
		summary = await runRekordboxImport(getDb(), path, { grids, cues, cuesGrid });
	} catch (e) {
		console.warn('[rekordbox] import failed:', e);
		if (e instanceof UnreadableExport) return unreadable(path);
		return json({ problem: 'import_failed' }, { status: 500 });
	}
	return json({ ...summary, path: tildePath(summary.path) });
};
