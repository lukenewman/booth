import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** POST → { path } of the export picked in the desktop app's native Open dialog, null if cancelled; 404 outside it, like /api/setup/music/choose. */
export const POST: RequestHandler = async () => {
  const bridge = globalThis.__boothDesktop;
  if (!bridge) return json({ error: 'not_desktop' }, { status: 404 });
  return json({ path: await bridge.chooseRekordboxExport() });
};
