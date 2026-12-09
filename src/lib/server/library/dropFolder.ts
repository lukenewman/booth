import type { Database } from 'bun:sqlite';
import { accessSync, constants, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve, sep } from 'node:path';
import { setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { listDestinations } from '../backup/library';
import { inboxSizes } from '../sources/local/ingest';
import { dropWatcher } from '../sources/local/drop_watcher';
import { resolvedInboxRoot, resolvedLibraryRoot } from '../sources/local/ingest_env';
import { musicAppMediaFolder } from '../takeover/status';
import { listFolderSources } from './folders';

/**
 * Where the drop folder ("Add to Library") may live (BOO-242). It is the
 * counterpart of `checkBoothFolder`: it may not sit on top of anything Booth
 * reads or writes, and it stays put while files are still waiting in it.
 */
export class DropFolderError extends Error {}

export interface ForbiddenPlace {
  path: string;
  why: string;
}

const clean = (p: string) => resolve(p).replace(/\/+$/, '');
const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer + sep);

/** Whether `path` is the home folder or a folder above it (an absolute path only; others are asked for in full elsewhere). */
export function isHomeOrAbove(path: string): boolean {
  return isAbsolute(path) && within(clean(homedir()), clean(path));
}

/** Places no other Booth folder may overlap: Music.app’s media folder, folder sources, backup folders. */
export function sharedForbiddenPlaces(db: Database): ForbiddenPlace[] {
  const media = musicAppMediaFolder(db);
  return [
    ...(media ? [{ path: media, why: 'Music.app’s media folder' }] : []),
    ...listFolderSources(db).map((f) => ({ path: f.path, why: 'a folder Booth reads music from' })),
    ...listDestinations(db).filter((d) => d.kind === 'folder').map((d) => ({ path: d.path, why: 'a backup folder' })),
  ];
}

export function checkDropFolder(
  path: string,
  opts: { current: { path: string; waiting: number }; forbidden: ForbiddenPlace[] },
): string {
  if (!isAbsolute(path)) throw new DropFolderError('Give the folder’s full path.');
  const chosen = clean(path);
  if (chosen === clean(opts.current.path)) return chosen;
  if (isHomeOrAbove(path)) throw new DropFolderError('That’s your whole home folder. Pick a folder of its own.');
  if (opts.current.waiting > 0) throw new DropFolderError('Files are still waiting in the drop folder. Let them finish, or move them out, first.');
  for (const f of opts.forbidden) {
    const place = clean(f.path);
    if (within(chosen, place) || within(place, chosen)) {
      throw new DropFolderError(`That folder overlaps ${f.why}. Pick a folder of its own.`);
    }
  }
  return chosen;
}

/**
 * Choose the drop folder: check it, create it, save it and make the watcher
 * notice. `rearm` is the watcher's own check by default (it re-arms when the
 * folder changed); tests pass a stub.
 */
export function chooseDropFolder(db: Database, path: string, deps: { rearm?: () => Promise<unknown> } = {}): string {
  const current = resolvedInboxRoot();
  const chosen = checkDropFolder(path, {
    // What is there decides, not the watcher's last status; this doesn't touch the settle map.
    current: { path: current, waiting: inboxSizes(current, [resolvedLibraryRoot()]).size },
    forbidden: [
      { path: resolvedLibraryRoot(), why: 'Booth’s folder' },
      ...sharedForbiddenPlaces(db),
    ],
  });
  if (chosen !== clean(current)) {
    try {
      mkdirSync(chosen, { recursive: true });
      accessSync(chosen, constants.W_OK);
    } catch {
      throw new DropFolderError('Booth can’t write to that folder.');
    }
    writeSetting('BOOTH_INBOX_PATH', chosen);
    setEnv('BOOTH_INBOX_PATH', chosen);
    (deps.rearm ?? (() => dropWatcher().checkNow()))().catch((e) => console.warn('[drop] re-arm failed:', e));
  }
  return chosen;
}
