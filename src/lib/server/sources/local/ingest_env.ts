import { env } from '$lib/server/env';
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
