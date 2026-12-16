import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { analysisFailures, retryFailures, RETRYABLE, type FailureReason } from '$lib/server/analysis/failures';
import { kickAnalysisQueue } from '$lib/server/analysis/queue';

/** GET → files whose analysis failed, grouped by reason, with their tracks. */
export const GET: RequestHandler = () => json({ groups: analysisFailures(getDb()) });

/** POST { retry: reason } → tries that reason's files again (only reasons a retry can fix). */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { retry?: unknown };
  const reason = body.retry as FailureReason;
  if (!RETRYABLE.includes(reason)) throw error(400, 'nothing to retry for that reason');
  const retried = retryFailures(getDb(), reason);
  if (retried) kickAnalysisQueue();
  return json({ retried, groups: analysisFailures(getDb()) });
};
