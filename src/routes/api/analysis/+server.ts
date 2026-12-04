import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { analysisStatus, kickAnalysisQueue, setAnalysisScope, setQueueMode } from '$lib/server/analysis/queue';
import { requestAnalysis, type AnalysisTarget } from '$lib/server/analysis/requests';
import { getDb } from '$lib/server/db';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';

/** Whether rekordbox is connected. */
const rekordboxState = () => ({ rekordboxConnected: rekordboxXmlPath() !== null });

/** GET → the queue's progress, and whether rekordbox is connected. */
export const GET: RequestHandler = () => json({ ...analysisStatus(), ...rekordboxState() });

/**
 * POST { mode?, batteryOverride?, scope?, analyse? } → saves and applies them.
 * mode: 'normal' | 'fast'; scope: 'requested' | 'library';
 * analyse: { kind: 'track' | 'release' | 'playlist', id } queues that target's files
 * and answers with `requested: { files, analysed }` as well.
 */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { mode?: unknown; batteryOverride?: unknown; scope?: unknown; analyse?: unknown };
  let requested: { files: number; analysed: number } | undefined;
  const a = body.analyse as Partial<AnalysisTarget> | undefined;
  if (a && (a.kind === 'track' || a.kind === 'release' || a.kind === 'playlist') && typeof a.id === 'string') {
    requested = requestAnalysis(getDb(), { kind: a.kind, id: a.id });
    if (requested.files > requested.analysed) kickAnalysisQueue();
  }
  if (body.scope === 'requested' || body.scope === 'library') {
    writeSetting('BOOTH_ANALYSIS_SCOPE', body.scope);
    setEnv('BOOTH_ANALYSIS_SCOPE', body.scope);
    setAnalysisScope(body.scope);
  }
  if (body.mode !== undefined || body.batteryOverride !== undefined) {
    const status = analysisStatus();
    const mode = body.mode === 'fast' ? 'fast' : body.mode === 'normal' ? 'normal' : status.mode;
    const override = typeof body.batteryOverride === 'boolean' ? body.batteryOverride : status.batteryOverride;
    for (const [k, v] of [['BOOTH_ANALYSIS_MODE', mode], ['BOOTH_ANALYSIS_BATTERY_OVERRIDE', override ? '1' : '0']] as const) {
      writeSetting(k, v);
      setEnv(k, v);
    }
    setQueueMode(mode, override);
  }
  return json({ ...analysisStatus(), ...rekordboxState(), ...(requested ? { requested } : {}) });
};
