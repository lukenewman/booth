import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { FindingError, settleFinding, type SettleAction } from '$lib/server/library/findings';
import { runFreshSync } from '$lib/server/library/sync_run';
import { moveToTrash } from '$lib/server/trash';
import { applyEdit } from '$lib/server/edits/apply';
import { liveDeps } from '$lib/server/edits/live';
import { DECISION_SETTLES } from '$lib/server/edits/types';

export const POST: RequestHandler = async ({ params, request }) => {
  const db = getDb();
  const action = (await request.json()) as SettleAction;
  if ((DECISION_SETTLES as readonly string[]).includes(action.type)) {
    const r = applyEdit(
      db,
      { at: new Date().toISOString(), origin: 'desktop', body: { type: 'finding.settle', findingId: params.id, action: action.type as (typeof DECISION_SETTLES)[number] } },
      liveDeps
    );
    // A finding that's gone or already settled answered 400 before edits existed; keep that.
    if (r.status === 'missing') throw error(400, r.reason ?? 'this finding is no longer open');
    if (r.status === 'refused') throw error(r.code ?? 400, r.reason ?? 'refused');
    return json({ ok: true, synced: false, notTrashed: [] });
  }
  let result: ReturnType<typeof settleFinding>;
  try {
    result = settleFinding(db, params.id, action);
  } catch (e) {
    if (e instanceof FindingError) throw error(400, e.message);
    throw e;
  }
  // Trash before the sync, so it sees the files gone. They're already out of
  // the library, so a copy that couldn't be moved just stays on disk.
  const notTrashed = result.trash?.length ? await moveToTrash(result.trash) : [];
  // Keep-one and forget take effect through the sync's prune (~1s). A sync
  // already running read the file list before this change, so wait for a
  // fresh one rather than joining it.
  if (result.needsSync) await runFreshSync(db, 'local');
  result.afterSync?.();
  return json({ ok: true, synced: result.needsSync, notTrashed });
};
