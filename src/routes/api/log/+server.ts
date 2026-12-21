import type { RequestHandler } from './$types';

const MAX_BODY = 8 * 1024;

/** POST { message, stack } → an error in the page goes in booth's log (BOO-353). */
export const POST: RequestHandler = async ({ request }) => {
  // JSON only: another site's page can't send that here without being refused first.
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null, { status: 415 });
  const text = await request.text();
  if (text.length > MAX_BODY) return new Response(null, { status: 413 });
  let body: { message?: unknown; stack?: unknown } | null = null;
  try {
    body = JSON.parse(text);
  } catch {}
  if (typeof body?.message !== 'string') return new Response(null, { status: 400 });
  console.error(`[page] ${body.message}${typeof body.stack === 'string' ? `\n${body.stack}` : ''}`);
  return new Response(null, { status: 204 });
};
