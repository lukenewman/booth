import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { dropWatcher } from '$lib/server/sources/local/drop_watcher';

/** POST → looks at the drop folder now (starting a sync if a file has settled) and returns where it stands. */
export const POST: RequestHandler = async () => json(await dropWatcher().checkNow());
