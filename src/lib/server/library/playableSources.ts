/**
 * Sources whose tracks can be streamed: the adapters that implement
 * `resolveTrackStream`. A constant rather than a registry lookup so the read
 * queries don't import the registry, which loads every adapter's sync and file
 * code. Booth Cloud runs these queries on a server with no files.
 * `scripts/verify-cloud-safe-imports.ts` checks it against the adapters.
 */
export const PLAYABLE_SOURCE_IDS: ReadonlySet<string> = new Set(['local']);
