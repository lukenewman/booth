import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { previewRekordboxImport } from '$lib/server/library/rekordboxImport';
import { importFinished, ImportRefused, importStateNow, previewTracks, retryImport, startImport, type ImportRequest } from '$lib/server/library/rekordboxJob';
import { asBring, connectedExport, unreadable } from '$lib/server/library/rekordboxRequest';
import { readBring, type Bring } from '$lib/server/library/rekordboxTracks';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { tildePath } from '$lib/server/sources/local/music_library';

/**
 * GET → what an import would change, the choices to prefill, and how the last or running import stands.
 * 409 not connected; 400 { problem, path } for a bad export. `?state=1` → only how it stands, for polling.
 */
export const GET: RequestHandler = ({ url }) => {
	const db = getDb();
	if (url.searchParams.get('state')) return json(importStateNow(db));
	const path = connectedExport();
	if (typeof path !== 'string') return path;
	try {
		const p = previewRekordboxImport(db, path);
		const hasTracks = !!db.prepare(`SELECT 1 FROM track LIMIT 1`).get();
		// Connecting rekordbox never added tracks for people already using Booth: they start on none.
		const bring: Bring = readBring(db) ?? { kind: hasTracks ? 'none' : 'library' };
		return json({ ...p, path: tildePath(p.path), bring, hasTracks, state: importStateNow(db) });
	} catch {
		return unreadable(path);
	}
};

/**
 * POST { bring, playlists, grids, cues, cuesGrid, previewed, rightLibrary } → start importing; 202 with the state once
 * the export has been read. 409 { problem: 'changed' | 'another_library' } when it isn't what was previewed.
 * POST { retry: true } → run the unfinished import again, from Booth's copy.
 */
export const POST: RequestHandler = async ({ request }) => {
	const db = getDb();
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (body?.retry === true) {
		// The export itself may be gone by now; Booth's copy is what's read.
		return answer(rekordboxXmlPath() ?? '', (path) => retryImport(db, path));
	}
	const { grids, cues, cuesGrid, playlists, previewed, rightLibrary } = body ?? {};
	if (typeof grids !== 'boolean' || typeof cues !== 'boolean' || typeof cuesGrid !== 'boolean') return json({ problem: 'bad_request' }, { status: 400 });
	const choices = { grids, cues, cuesGrid };
	const path = connectedExport();
	if (typeof path !== 'string') return path;

	// TODO(BOO-341): the import dialog before its new choices sends only these three. Goes when the dialog does.
	if (body && !('bring' in body)) return importAsBefore(path, choices);

	const bring = asBring(body?.bring);
	const seen = previewed as { modifiedAt?: unknown; leaving?: unknown } | null | undefined;
	if (!bring || (bring.kind === 'playlists' && !bring.picked.length) || typeof seen?.modifiedAt !== 'string' || typeof seen.leaving !== 'number') {
		return json({ problem: 'bad_request' }, { status: 400 });
	}
	const req: ImportRequest = {
		bring,
		choices,
		playlists: Array.isArray(playlists) ? playlists.filter((x): x is string => typeof x === 'string') : [],
		previewed: { modifiedAt: seen.modifiedAt, leaving: seen.leaving },
		rightLibrary: rightLibrary === true,
	};
	return answer(path, () => startImport(db, path, req));
};

async function answer(path: string, start: (path: string) => ReturnType<typeof startImport>): Promise<Response> {
	try {
		const state = await start(path);
		return state.phase === 'failed' && state.step === 'export' ? unreadable(path) : json(state, { status: 202 });
	} catch (e) {
		if (e instanceof ImportRefused) return json({ problem: e.problem }, { status: 409 });
		console.warn('[rekordbox] import failed to start:', e);
		return json({ problem: 'import_failed' }, { status: 500 });
	}
}

/** What comes in stays as last chosen (none, at first), and the answer waits for the import to finish. Never takes a track out. */
async function importAsBefore(path: string, choices: ImportRequest['choices']): Promise<Response> {
	const db = getDb();
	const bring = readBring(db) ?? { kind: 'none' };
	let modifiedAt: string;
	try { modifiedAt = previewTracks(db, path, bring).modifiedAt; } catch { return unreadable(path); }
	const res = await answer(path, () => startImport(db, path, { bring, choices, playlists: [], previewed: { modifiedAt, leaving: 0 }, rightLibrary: false }));
	if (res.status !== 202) return res;
	const state = await importFinished(db);
	return state.phase === 'done' ? json(state) : json({ problem: 'import_failed' }, { status: 500 });
}
