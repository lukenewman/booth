import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { MAX_FEEDBACK_BYTES, readFeedback } from '$lib/feedback';
import { feedbackView, send } from '$lib/server/feedback/live';

/** GET → FeedbackView: whether this build sends, and the state and log to attach, as they are now. */
export const GET: RequestHandler = () => json(feedbackView());

/** POST { text } → { problem: null } once it has arrived, or why it didn't. The text goes out as it came. */
export const POST: RequestHandler = async ({ request }) => {
  // JSON only: another site's page can't send that here without being refused first.
  if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'unknown_request' }, { status: 415 });
  const body = await request.text();
  // Escapes can make it longer than what they stand for, but not by this much.
  if (body.length > 3 * MAX_FEEDBACK_BYTES) return json({ error: 'too_large' }, { status: 413 });
  let text: unknown;
  try {
    text = (JSON.parse(body) as { text?: unknown } | null)?.text;
  } catch {}
  if (typeof text !== 'string' || !readFeedback(text)) return json({ error: 'unknown_request' }, { status: 400 });
  return json({ problem: await send(text) });
};
