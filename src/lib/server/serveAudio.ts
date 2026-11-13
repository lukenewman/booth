import { error } from '@sveltejs/kit';
import { existsSync } from 'node:fs';

export { mimeFromPath } from './audioMime';

/** An audio file on disk as a response, honouring Range so the player can seek. */
export function serveAudioFile(path: string, mimeType: string, request: Request): Response {
  if (!existsSync(path)) throw error(404, 'Audio file not found on disk');

  const file = Bun.file(path);
  const fileSize = file.size;
  const rangeHeader = request.headers.get('range');

  if (rangeHeader) {
    const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
    if (match) {
      const start = parseInt(match[1], 10);
      const end = match[2] ? parseInt(match[2], 10) : fileSize - 1;
      const safeEnd = Math.min(end, fileSize - 1);
      if (start >= fileSize) {
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Range': `bytes */${fileSize}`,
          },
        });
      }
      const chunk = file.slice(start, safeEnd + 1);
      return new Response(chunk, {
        status: 206,
        headers: {
          'Content-Type': mimeType,
          'Content-Range': `bytes ${start}-${safeEnd}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(safeEnd - start + 1),
        },
      });
    }
  }

  return new Response(file, {
    headers: {
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(fileSize),
    },
  });
}
