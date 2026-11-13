import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { listSources } from '$lib/server/sources/registry';
import { isPlayable, type Playable } from '$lib/server/sources/types';
import { serveAudioFile } from '$lib/server/serveAudio';

export const GET: RequestHandler = async ({ params, request }) => {
  const db = getDb();

  // Verify track exists.
  const track = db
    .prepare(`SELECT id FROM track WHERE id = ?`)
    .get(params.trackId) as { id: string } | undefined;
  if (!track) throw error(404, 'Track not found');

  // Find source links for this track.
  const links = db
    .prepare(
      `SELECT source FROM source_link WHERE entity_kind='track' AND entity_id=?`,
    )
    .all(params.trackId) as { source: string }[];

  const sourceIds = new Set(links.map((l) => l.source));
  const playableSources = listSources().filter(
    (s): s is typeof s & Playable => sourceIds.has(s.id) && isPlayable(s),
  );

  // Try each playable source until one resolves a stream.
  let stream = null;
  for (const source of playableSources) {
    stream = await source.resolveTrackStream(params.trackId, db);
    if (stream) break;
  }

  if (!stream) throw error(404, 'No audio available for this track');

  if (stream.kind === 'redirect') {
    return new Response(null, {
      status: 302,
      headers: { Location: stream.url },
    });
  }

  // kind === 'file'
  return serveAudioFile(stream.path, stream.mimeType, request);
};
