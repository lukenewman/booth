import { json } from '@sveltejs/kit';
import { tildePath } from '../sources/local/music_library';
import { checkRekordboxXml } from './rekordbox';
import { rekordboxXmlPath } from './rekordbox_env';
import type { Bring } from './rekordboxTracks';

/** What the import's two routes share: the connected export, and reading a choice from a request. */

/** The connected export, checked: a path, or a Response to send back. */
export function connectedExport(): string | Response {
  const path = rekordboxXmlPath();
  if (!path) return json({ problem: 'not_connected' }, { status: 409 });
  const check = checkRekordboxXml(path);
  if (!check.ok) return json({ problem: check.problem, path: tildePath(check.path) }, { status: 400 });
  return path;
}

export const unreadable = (path: string) => json({ problem: 'not_an_export', path: tildePath(path) }, { status: 400 });

export function asBring(x: unknown): Bring | null {
  const b = x as { kind?: unknown; picked?: unknown } | null | undefined;
  if (b?.kind === 'library' || b?.kind === 'none') return { kind: b.kind };
  if (b?.kind !== 'playlists' || !Array.isArray(b.picked)) return null;
  const picked = b.picked as { id?: unknown; name?: unknown }[];
  if (!picked.every((p) => typeof p?.id === 'string' && typeof p.name === 'string')) return null;
  return { kind: 'playlists', picked: picked.map((p) => ({ id: p.id as string, name: p.name as string })) };
}
