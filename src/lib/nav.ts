// Rail navigation values and their URL form. Pure, so plain Bun scripts can
// load it; the explorer store re-exports everything here.

export type NavSection = 'hub' | 'library' | 'sources' | 'playlist' | 'stick';
export interface NavValue { section: NavSection; item: string; }

export type EntityKind = 'releases' | 'tracks' | 'artists';

export const DEFAULT_NAV: NavValue = { section: 'library', item: 'all' };

export interface ParsedNav { nav: NavValue; entityHint: EntityKind | null; openDiscogs: boolean }

/**
 * Parse a `?nav=section:item` value. Old `library:all-releases` /
 * `library:all-tracks` URLs redirect to the consolidated `library:all` item
 * and carry their entity-kind forward via the returned `entityHint`. Old
 * Add → Discogs links (`add:*`) open Browse → All on the releases lens with
 * `openDiscogs`, so the Discogs search runs once on arrival.
 */
export function parseNav(raw: string | null): ParsedNav {
  const fallback = (): ParsedNav => ({ nav: { ...DEFAULT_NAV }, entityHint: null, openDiscogs: false });
  if (!raw) return fallback();
  const [section, item] = raw.split(':');
  if (section === 'add') return { nav: { ...DEFAULT_NAV }, entityHint: 'releases', openDiscogs: true };
  if (section !== 'hub' && section !== 'library' && section !== 'sources' && section !== 'playlist' && section !== 'stick') {
    return fallback();
  }
  if (!item) return fallback();
  if (section === 'library' && item === 'all-releases') {
    return { nav: { section: 'library', item: 'all' }, entityHint: 'releases', openDiscogs: false };
  }
  if (section === 'library' && item === 'all-tracks') {
    return { nav: { section: 'library', item: 'all' }, entityHint: 'tracks', openDiscogs: false };
  }
  const nav: NavValue = { section, item };
  return { nav, entityHint: navEntityHint(nav), openDiscogs: false };
}

/**
 * Rail items that only make sense under one entity lens. `library:starred` is
 * a tracks concept and `library:unvetted` a releases concept, so landing on
 * either with the wrong lens active shows an empty or nonsensical list.
 *
 * This only sets the lens on arrival — `Tab` still switches it afterward.
 */
export function navEntityHint(nav: NavValue): EntityKind | null {
  if (nav.section !== 'library') return null;
  if (nav.item === 'starred') return 'tracks';
  if (nav.item === 'unvetted') return 'releases';
  if (nav.item === 'untagged') return 'releases';
  return null;
}

export function navToString(nav: NavValue): string {
  return `${nav.section}:${nav.item}`;
}
