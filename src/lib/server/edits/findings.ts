import type { Database } from 'bun:sqlite';
import { FindingError, settleFinding } from '$lib/server/library/findings';
import { applied, missing, refused, type ApplyResult } from './result';
import { DECISION_SETTLES, type FindingEdit } from './types';

/**
 * Settling a finding by a decision only: keep both, leave, acknowledge. Keep
 * one and forget exclude files and need a sync, so they stay on the desktop's
 * own route and never come through an edit.
 */
export function applyFinding(db: Database, body: FindingEdit): ApplyResult {
  if (!(DECISION_SETTLES as readonly string[]).includes(body.action)) {
    return refused(`${body.action} can only be done on the desktop`);
  }
  const row = db.prepare(`SELECT state FROM finding WHERE id = ?`).get(body.findingId) as { state: string } | null;
  // The reasons match what settleFinding said, so the desktop route can pass them straight on.
  if (!row) return missing(`no such finding: ${body.findingId}`);
  if (row.state !== 'open') return missing('this finding is no longer open');
  try {
    const r = settleFinding(db, body.findingId, { type: body.action });
    if (r.needsSync || r.trash?.length) {
      // A decision never needs a sync or trashes files; if one ever does, something changed underneath.
      throw new Error(`settling by ${body.action} unexpectedly needs a sync or trash`);
    }
    return applied();
  } catch (e) {
    if (e instanceof FindingError) return refused(e.message);
    throw e;
  }
}
