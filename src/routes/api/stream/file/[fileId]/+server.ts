import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { mimeFromPath, serveAudioFile } from '$lib/server/serveAudio';

/**
 * One specific file, by its id. Track streaming picks a file for the track;
 * Needs attention plays each duplicate copy, and two copies can share a track.
 */
export const GET: RequestHandler = async ({ params, request }) => {
  const row = getDb().prepare(`SELECT path FROM audio_file WHERE id = ?`).get(params.fileId) as { path: string } | null;
  if (!row) throw error(404, 'File not found');
  return serveAudioFile(row.path, mimeFromPath(row.path), request);
};
