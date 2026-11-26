import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { sticksForPlaylist } from '$lib/server/stick/sticks';

/** GET → { sticks: { id, name }[] } this playlist goes on. */
export const GET: RequestHandler = ({ params }) => json({ sticks: sticksForPlaylist(getDb(), params.id) });
