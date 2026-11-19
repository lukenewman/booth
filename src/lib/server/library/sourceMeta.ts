import type { EntityKind } from '../sources/types';

/**
 * The sources' names and what each contributes, as the registry declares them.
 * A constant so Booth Cloud can answer `/api/sources` without importing the
 * registry, which loads every adapter's sync and file code.
 * `scripts/verify-cloud-safe-imports.ts` checks it against the adapters.
 */
export const SOURCE_META: readonly { id: string; name: string; contributes: EntityKind[]; isStub?: boolean }[] = [
  { id: 'discogs', name: 'Discogs', contributes: ['release', 'track'] },
  { id: 'local', name: 'Local', contributes: ['track', 'release'] },
];
