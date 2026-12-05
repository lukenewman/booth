import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { cloudConfig } from '$lib/server/cloud/config';
import { cloudSyncStatus } from '$lib/server/cloud/live';
import { latestMigration } from '$lib/server/db/migrate';

/**
 * GET → { configured, url, detached, running, lastOkAt, lastError, outbox, cloud,
 * desktopMigration, cloudMigration }: this Mac's side of the sync and the
 * cloud's own /status (null when it can't be reached or nothing is
 * configured), plus the database version each side runs, so a mismatch can
 * name the side that's behind, and how many recovery codes are left (null
 * when the cloud can't be asked). Never includes the token.
 */
export const GET: RequestHandler = async () => {
  const config = cloudConfig();
  let cloud: unknown = null;
  // The cloud's code version, from the header on every sync answer (its /status `migration` is the last snapshot's).
  let cloudMigration: string | null = null;
  let recovery: { left: number; withKey: number } | null = null;
  if (config) {
    try {
      const res = await fetch(`${config.url}/api/cloud/v1/status`, {
        headers: { authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        cloud = await res.json();
        cloudMigration = res.headers.get('booth-migration');
      }
    } catch {
      /* unreachable: cloud stays null */
    }
    try {
      const res = await fetch(`${config.url}/api/cloud/v1/recovery`, { headers: { authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(10_000) });
      if (res.ok) recovery = (await res.json()) as { left: number; withKey: number };
    } catch {
      /* unreachable: recovery stays null */
    }
  }
  return json({ configured: config !== null, url: config?.url ?? null, detached: config?.detached ?? false, ...cloudSyncStatus(), cloud, desktopMigration: latestMigration(), cloudMigration, recovery });
};
