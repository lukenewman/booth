import { env, setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { ingestHooks } from './ingest';
import { defaultInboxRoot, defaultLibraryRoot } from './ingest_paths';
import { keptRootFor } from '../../handover/paths';

/**
 * The only ingest module allowed to import `$env`. Callers resolve the roots
 * here and pass them into the pure modules, matching how the recording feature
 * keeps its path helpers runnable under plain bun.
 */
export function resolvedInboxRoot(): string {
  return env.BOOTH_INBOX_PATH || defaultInboxRoot();
}

/** Booth's folder: the one the user chose, else a test build's suggestion, else the default. */
export function resolvedLibraryRoot(): string {
  return env.BOOTH_LIBRARY_PATH || env.BOOTH_SUGGESTED_LIBRARY_PATH || defaultLibraryRoot();
}

/** Where hand-over keeps the originals: next to Booth's folder unless set. */
export function resolvedKeptRoot(): string {
  return env.BOOTH_KEPT_ORIGINALS_PATH || keptRootFor(resolvedLibraryRoot());
}

/**
 * The first time files are filed into a Booth folder nobody chose (the
 * default), save it, so a later change of default can't strand them.
 * Returns whether it saved.
 */
export function rememberLibraryRoot(libraryRoot: string): boolean {
  if (env.BOOTH_LIBRARY_PATH?.trim() || env.BOOTH_SUGGESTED_LIBRARY_PATH?.trim()) return false;
  // Only the real default is ever saved: a root a test or a caller passed in is not a choice.
  if (libraryRoot !== defaultLibraryRoot() || libraryRoot !== resolvedLibraryRoot()) return false;
  writeSetting('BOOTH_LIBRARY_PATH', libraryRoot);
  setEnv('BOOTH_LIBRARY_PATH', libraryRoot);
  console.log(`[library] first files filed into ${libraryRoot}; saved it as the Booth folder`);
  return true;
}
ingestHooks.filedInto = rememberLibraryRoot;
