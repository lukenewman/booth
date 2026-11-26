import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env, setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { analysisStatus, setQueueMode } from '$lib/server/analysis/queue';
import { analysisSourceFrom, setBpmSource, type AnalysisSource } from '$lib/server/library/bpm';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';

/** The setting as saved, the one in force (rekordbox only while connected), and whether rekordbox is connected. */
function sourceState() {
  const chosen: AnalysisSource = env.BOOTH_ANALYSIS_SOURCE === 'rekordbox' ? 'rekordbox' : 'booth';
  return { source: chosen, rekordboxConnected: rekordboxXmlPath() !== null };
}

/** GET → the queue's progress plus the Booth/rekordbox setting. */
export const GET: RequestHandler = () => json({ ...analysisStatus(), ...sourceState() });

/**
 * POST { mode?, batteryOverride?, source? } → saves and applies them.
 * mode: 'normal' | 'fast'; source: 'booth' | 'rekordbox'.
 */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { mode?: unknown; batteryOverride?: unknown; source?: unknown };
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
  if (body.source === 'booth' || body.source === 'rekordbox') {
    writeSetting('BOOTH_ANALYSIS_SOURCE', body.source);
    setEnv('BOOTH_ANALYSIS_SOURCE', body.source);
    setBpmSource(analysisSourceFrom({ BOOTH_ANALYSIS_SOURCE: body.source, REKORDBOX_XML_PATH: rekordboxXmlPath() ?? '' }));
  }
  return json({ ...analysisStatus(), ...sourceState() });
};
