/**
 * Mirror of the explorer's URL state. The Explorer.svelte shell keeps URL ↔
 * store sync; child components read from this store.
 *
 * URL params: ?nav=<section>:<item>, ?id=<entityId>, ?q=<query>, ?entity=<releases|tracks>
 *
 * `?entity` is an app-wide viewing lens, not a per-rail attribute — it persists
 * across rail switches and is toggled by the Tab key.
 */

import { DEFAULT_SORT, type SortKey } from '$lib/types';
import { parseGenreFilter, genreFilterToParams, type GenreFilter } from '$lib/genreFilter';
import { ALL_FORMATS, parseFormatFilter, formatFilterToParams, type FormatFilter } from '$lib/formatFilter';

export type NavSection = 'hub' | 'library' | 'sources' | 'add' | 'playlist' | 'stick';
export interface NavValue { section: NavSection; item: string; }

export type EntityKind = 'releases' | 'tracks' | 'artists';

const ENTITY_CYCLE: EntityKind[] = ['releases', 'tracks', 'artists'];

const DEFAULT_NAV: NavValue = { section: 'library', item: 'all' };

/**
 * Parse a `?nav=section:item` value. Old `library:all-releases` /
 * `library:all-tracks` URLs redirect to the consolidated `library:all` item
 * and carry their entity-kind forward via the returned `entityHint`.
 */
export function parseNav(raw: string | null): { nav: NavValue; entityHint: EntityKind | null } {
  if (!raw) return { nav: { ...DEFAULT_NAV }, entityHint: null };
  const [section, item] = raw.split(':');
  if (section !== 'hub' && section !== 'library' && section !== 'sources' && section !== 'add' && section !== 'playlist' && section !== 'stick') {
    return { nav: { ...DEFAULT_NAV }, entityHint: null };
  }
  if (!item) return { nav: { ...DEFAULT_NAV }, entityHint: null };
  if (section === 'library' && item === 'all-releases') {
    return { nav: { section: 'library', item: 'all' }, entityHint: 'releases' };
  }
  if (section === 'library' && item === 'all-tracks') {
    return { nav: { section: 'library', item: 'all' }, entityHint: 'tracks' };
  }
  const nav: NavValue = { section, item };
  return { nav, entityHint: navEntityHint(nav) };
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

class ExplorerState {
  nav = $state<NavValue>({ ...DEFAULT_NAV });
  id = $state<string | null>(null);
  q = $state<string>('');
  entity = $state<EntityKind>('releases');
  /** Listview ordering. Like `entity`, an app-wide lens rather than a per-rail attribute. */
  sort = $state<SortKey>(DEFAULT_SORT);
  /**
   * Genre/style filter over the library. Like the query it belongs to its
   * section (cleared when leaving it), but persists across library rail items.
   * Untagged is a rail item, not part of this filter.
   */
  genre = $state<GenreFilter>({});
  /** Browse's Vinyl / Digital filter. An app-wide lens like `sort`; applies on Browse → All and Starred only. */
  format = $state<FormatFilter>({ ...ALL_FORMATS });
  // Unlike the lens, the query belongs to its section: a Discogs search typed
  // in Add means nothing as a library filter, and the reverse. Each section
  // keeps the last query it had while you're elsewhere. Not persisted — only
  // the current section's query is in the URL.
  private queries = new Map<NavSection, string>();

  hydrate(params: URLSearchParams) {
    const parsed = parseNav(params.get('nav'));
    this.nav = parsed.nav;
    this.id = params.get('id');
    this.q = params.get('q') ?? '';
    const entity = params.get('entity');
    if (entity === 'releases' || entity === 'tracks' || entity === 'artists') {
      this.entity = entity;
    } else if (parsed.entityHint) {
      this.entity = parsed.entityHint;
    }
    const sort = params.get('sort');
    this.sort =
      sort === 'added-desc' || sort === 'added-asc' || sort === 'artist' ? sort : DEFAULT_SORT;
    const { untagged: _, ...genre } = parseGenreFilter(params);
    this.genre = genre;
    this.format = parseFormatFilter(params);
  }

  /** Serialize current state to URLSearchParams. Omits empty/default values. */
  serialize(): URLSearchParams {
    const params = new URLSearchParams();
    if (navToString(this.nav) !== navToString(DEFAULT_NAV)) {
      params.set('nav', navToString(this.nav));
    }
    if (this.id) params.set('id', this.id);
    if (this.q) params.set('q', this.q);
    if (this.entity !== 'releases') params.set('entity', this.entity);
    if (this.sort !== DEFAULT_SORT) params.set('sort', this.sort);
    genreFilterToParams({ ...this.genre, untagged: false }, params);
    formatFilterToParams(this.format, params);
    return params;
  }

  /**
   * Switch rail item. Clears the selected entity (different rail = different
   * list, so the old id rarely makes sense). Crucially does NOT touch
   * `entity` — the tracks/releases lens is app-wide, so it persists across
   * rail switches. The query is swapped for the new section's own (see
   * `queries`); moving between items within a section keeps it.
   */
  setNav(nav: NavValue) {
    if (nav.section !== this.nav.section) {
      this.queries.set(this.nav.section, this.q);
      this.q = this.queries.get(nav.section) ?? '';
      this.genre = {};
    }
    this.nav = nav;
    this.id = null;
    // parseNav's hint covers deep links and reloads; this covers rail clicks.
    const hint = navEntityHint(nav);
    if (hint) this.entity = hint;
  }

  setEntity(id: string | null) {
    this.id = id;
  }

  setQuery(q: string) {
    this.q = q;
  }

  setGenreFilter(f: GenreFilter) {
    this.genre = f;
  }

  /** Pill click: add a style to the include list, or take it back out. */
  toggleStyle(style: string) {
    const styles = this.genre.styles ?? { include: [], exclude: [] };
    const has = styles.include.includes(style);
    this.genre = {
      ...this.genre,
      styles: {
        include: has ? styles.include.filter((s) => s !== style) : [...styles.include, style],
        exclude: styles.exclude.filter((s) => s !== style),
      },
    };
  }

  setFormat(f: FormatFilter) {
    this.format = f;
  }

  /** The Vinyl / Digital filter shows, and applies, on Browse → All and Starred only. */
  formatApplies(): boolean {
    return this.nav.section === 'library' && (this.nav.item === 'all' || this.nav.item === 'starred');
  }

  setSort(sort: SortKey) {
    this.sort = sort;
  }

  setEntityKind(entity: EntityKind) {
    this.entity = entity;
  }

  toggleEntityKind() {
    const i = ENTITY_CYCLE.indexOf(this.entity);
    this.entity = ENTITY_CYCLE[(i + 1) % ENTITY_CYCLE.length];
  }
}

export const explorerState = new ExplorerState();
