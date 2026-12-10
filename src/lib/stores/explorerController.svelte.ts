/**
 * The explorer's brains, lifted out of what used to be a 1011-line
 * Explorer.svelte so DesktopShell and MobileShell can be thin views over one
 * source of truth rather than two navigation modes tangled in one component.
 *
 * Call this once from a component's script: the $effect and onMount calls
 * inside attach to that component's lifecycle, so state dies with the view.
 *
 * Two reactivity landmines are preserved deliberately — see `listLoading` and
 * the URL-sync effect. Do not "tidy" either.
 */
  import { page } from '$app/state';
  import { onMount, untrack } from 'svelte';
  import { explorerState } from '$lib/stores/explorerState.svelte';
  import { collection } from '$lib/stores/collection.svelte';
  import { groupByMaster, type SearchHit } from '$lib/discogs/group';
  import { matchRunout } from '$lib/discogs/runout';
  import { runouts } from '$lib/stores/runouts.svelte';
  import { playlists } from '$lib/stores/playlists.svelte';
  import { session } from '$lib/stores/session.svelte';
  import { toast } from '$lib/stores/toast.svelte';
  import { annotations } from '$lib/stores/annotations.svelte';
  import { genresStore } from '$lib/stores/genres.svelte';
  import { genreFilterToParams } from '$lib/genreFilter';
  import { formatSource, formatFilterToParams } from '$lib/formatFilter';

export function createExplorerController() {


  // ----- Source meta + counts ------------------------------------------------

  interface SourceWithState {
    id: string;
    name: string;
    contributes: ('track' | 'release' | 'artist')[];
    isStub: boolean;
    count: number;
    lastSyncedAt: string | null;
    lastSummary: unknown;
  }

  let sources = $state<SourceWithState[]>([]);
  let counts = $state({
    allReleases: 0,
    allTracks: 0,
    allArtists: 0,
    starredTracks: 0,
    unvettedReleases: 0,
    untaggedReleases: 0,
    attention: 0,
  });
  let syncing = $state<string | null>(null); // source id being synced

  async function loadSourcesAndCounts() {
    const [srcRes, allRel, allTrk, allArt, starTrk, unvetRel, untagRel, att] = await Promise.all([
      fetch('/api/sources').then((r) => r.json()),
      fetch('/api/library/releases?limit=1').then((r) => r.json()),
      fetch('/api/library/tracks?limit=1').then((r) => r.json()),
      fetch('/api/library/artists?limit=1').then((r) => r.json()),
      fetch('/api/library/tracks?starred=1&limit=1').then((r) => r.json()),
      fetch('/api/library/releases?vetted=0&limit=1').then((r) => r.json()),
      fetch('/api/library/releases?untagged=1&limit=1').then((r) => r.json()),
      fetch('/api/attention?count=1').then((r) => r.json()),
    ]);
    sources = srcRes;
    counts = {
      allReleases: allRel.total ?? 0,
      allTracks: allTrk.total ?? 0,
      allArtists: allArt.total ?? 0,
      starredTracks: starTrk.total ?? 0,
      unvettedReleases: unvetRel.total ?? 0,
      untaggedReleases: untagRel.total ?? 0,
      attention: att.open ?? 0,
    };
  }

  // ----- Listview data -------------------------------------------------------

  let listItems = $state<any[]>([]);
  let listTotal = $state(0);
  let listHasMore = $state(false);
  // The current view's size with no query, for the search placeholder
  // ("Search 5,668 tracks…"). Separate from listTotal, which shrinks to the
  // match count while a query is typed; null until the unfiltered load lands.
  let unfilteredTotal = $state<number | null>(null);

  // Searching Discogs from Browse: raw search hits (with masterId) + which
  // master is drilled into. The displayed rows are derived from these via
  // groupByMaster, kept apart from `listItems` (the library rows above them).
  // Discogs is searched only on request (the row, ⌘↩, a scan, an old Add
  // link), never per keystroke: `discogsQuery` is the text last searched, and
  // the block shows only while the search box still says exactly that.
  let searchHits = $state<SearchHit[]>([]);
  let discogsQuery = $state<string | null>(null);
  let discogsLoading = $state(false);
  let discogsGen = 0;
  let drillMasterId = $state<number | null>(null);
  // Filters a drilled master's versions by what's etched in the dead wax.
  // Belongs to one drill-in: entering or leaving a version list clears it.
  let runoutQuery = $state('');
  // Non-reactive: read+written by loadList from inside the load-list $effect,
  // which would trip Svelte's effect_update_depth_exceeded if it were $state.
  let listLoading = false;
  // Incremented on every reset load. Lets an in-flight request detect that a
  // newer one has started and discard its stale result instead of overwriting.
  let loadGen = 0;

  /** The `source` Browse's Vinyl / Digital filter adds, where it applies. */
  function browseSource(): 'discogs' | 'local' | undefined {
    return explorerState.formatApplies() ? formatSource(explorerState.format) : undefined;
  }

  /**
   * The library request for the current view, one page of it; null when the
   * view is empty by construction (a release-only source in the tracks lens).
   */
  function listRequest(offset: number, limit: number): string | null {
    const q = explorerState.q;
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    params.set('offset', String(offset));
    if (q) params.set('q', q);
    // Always explicit for releases/tracks rather than relying on the server's
    // own default, so the toolbar's selected chip and the rows can't disagree.
    // Artists have no date-added concept; the endpoint ignores it anyway.
    if (currentEntity !== 'artists') params.set('sort', explorerState.sort);

    const endpoint =
      currentEntity === 'tracks' ? '/api/library/tracks'
      : currentEntity === 'artists' ? '/api/library/artists'
      : '/api/library/releases';

    if (explorerState.nav.section === 'sources') {
      params.set('source', explorerState.nav.item);
    }
    const format = browseSource();
    if (format) params.set('source', format);
    // Untagged records have no genre to filter by: a leftover filter would
    // only empty the queue while its count says otherwise.
    const untaggedQueue = explorerState.nav.section === 'library' && explorerState.nav.item === 'untagged';
    if (currentEntity !== 'artists' && !untaggedQueue) genreFilterToParams(explorerState.genre, params);

    if (explorerState.nav.section === 'library') {
      if (explorerState.nav.item === 'starred') {
        // A star lives on a track, so the other two lenses need the derived
        // reading — releases/artists that a starred track belongs to —
        // rather than no filter at all, which would list the whole library.
        if (currentEntity === 'tracks') params.set('starred', '1');
        else params.set('has_starred', '1');
      } else if (explorerState.nav.item === 'unvetted') {
        // Vetting is a release-level fact; the tracks and artists lenses
        // have no honest reading of it, so they stay unfiltered.
        if (currentEntity === 'releases') params.set('vetted', '0');
      } else if (explorerState.nav.item === 'untagged') {
        // Like vetting, tagging is a release-level fact.
        if (currentEntity === 'releases') params.set('untagged', '1');
      }
    }

    // Release-only sources (e.g. Discogs) in tracks-mode: short-circuit to an
    // empty list — the explicit empty-state below explains "no tracks
    // indexed for this source" rather than pretending we hit the server.
    if (
      currentEntity === 'tracks'
      && explorerState.nav.section === 'sources'
      && selectedSource
      && !selectedSource.contributes.includes('track')
    ) {
      return null;
    }
    return `${endpoint}?${params.toString()}`;
  }

  /** Rows as the list views want them, seeding stars, notes and vetted marks from every page. */
  function listRows(raw: any[]): any[] {
    let items = raw;
    if (currentEntity === 'releases') {
      items = items.map((it: any) => ({
        ...it,
        thumbUrl: it.thumb_url ?? null,
        coverUrl: it.cover_url ?? null,
      }));
    }
    // Seed the annotation store from every page so stars and vetted checks
    // render on first paint rather than after a second round-trip.
    if (currentEntity === 'tracks') {
      annotations.hydrateTracks(items);
      annotations.hydrateNotes(items);
    }
    if (currentEntity === 'releases') annotations.hydrateReleases(items);
    return items;
  }

  /** An in-place reload asked for while a scroll page was loading; it runs when the page is in. */
  let reloadAfterPage = false;
  /** Whether the list load under way is a fresh one (a navigation), not a scroll page. */
  let loadingFresh = false;
  /** One in-place reload at a time; one asked for meanwhile runs once it's done (coalesced). */
  let reloadRunning = false;
  let reloadAgain = false;

  /**
   * Refetch the rows already loaded, in place: as many as are showing (at
   * least one page), so a list scrolled past the first page keeps its place.
   * Never the Add view (a Discogs search and its drill-down are the person's
   * own state, not the library's), a playlist or the attention view.
   *
   * At most one runs at a time, so an older, slower reload can never land on
   * top of a newer one: a request while one runs reruns it once it's done.
   * During a scroll page it waits for the page; during a navigation's fresh
   * load it is dropped, since that load fetches the list anew.
   */
  async function reloadListInPlace() {
    if (explorerState.nav.section === 'playlist' || explorerState.nav.section === 'stick' || explorerState.nav.section === 'hub' || isAttentionView) return;
    if (listLoading) { if (!loadingFresh) reloadAfterPage = true; return; }
    if (reloadRunning) { reloadAgain = true; return; }
    reloadRunning = true;
    try {
      // A scroll page appended meanwhile leaves these rows short of the list: go again.
      if ((await reloadRowsOnce()) === 'stale') reloadAgain = true;
    } finally {
      reloadRunning = false;
    }
    if (reloadAgain) {
      reloadAgain = false;
      void reloadListInPlace();
    }
  }

  async function reloadRowsOnce(): Promise<'done' | 'stale'> {
    const gen = loadGen;
    const startLength = listItems.length;
    const want = Math.max(startLength, 200);
    const rows: any[] = [];
    let total = 0;
    let more = false;
    while (rows.length < want) {
      const request = listRequest(rows.length, Math.min(500, want - rows.length));
      if (!request) return 'done';
      // Anything but a good answer leaves the list as it is (an error body has no rows).
      const res = await fetch(request).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      // A navigation started a fresh load meanwhile: that one wins.
      if (gen !== loadGen || !res) return 'done';
      const items: any[] = res.items ?? [];
      rows.push(...items);
      total = res.total ?? rows.length;
      more = !!res.hasMore;
      if (!more || items.length === 0) break;
    }
    if (gen !== loadGen) return 'done';
    if (listItems.length !== startLength) return 'stale';
    listItems = listRows(rows);
    listTotal = total;
    if (!explorerState.q) unfilteredTotal = total;
    listHasMore = more;
    return 'done';
  }

  async function loadList(reset: boolean) {
    // Pagination loads (reset=false) still guard against concurrency.
    // Reset loads always proceed — they capture the current generation so any
    // in-flight load from a previous entity/nav state is silently discarded.
    if (!reset && listLoading) return;
    // Playlist view owns its own data (PlaylistView reads playlists.openPlaylist);
    // never fire library fetches for the playlist section.
    if (explorerState.nav.section === 'playlist') return;
    // So do the sticks pages.
    if (explorerState.nav.section === 'stick') return;
    // So does the library hub.
    if (explorerState.nav.section === 'hub') return;
    // So does the needs-attention view.
    if (isAttentionView) return;
    const gen = reset ? ++loadGen : loadGen;
    listLoading = true;
    loadingFresh = reset;
    const offset = reset ? 0 : listItems.length;

    try {
      const q = explorerState.q;
      if (reset && !q) unfilteredTotal = null;
      const request = listRequest(offset, 200);
      if (!request) {
        listItems = [];
        listTotal = 0;
        listHasMore = false;
        if (!q) unfilteredTotal = 0;
        return;
      }

      const res = await fetch(request).then((r) => r.json());
      // Discard result if a newer reset load has started since we began fetching.
      if (gen !== loadGen) return;
      const items = listRows(res.items ?? []);

      listItems = reset ? items : [...listItems, ...items];
      listTotal = res.total ?? listItems.length;
      if (!q) unfilteredTotal = listTotal;
      listHasMore = !!res.hasMore;
    } finally {
      if (gen === loadGen) {
        listLoading = false;
        // A change arrived while a scroll page was loading: reload what's loaded now it's in.
        // (A fresh load fetched the list anew, so a request during one was dropped.)
        const again = reloadAfterPage && !reset;
        reloadAfterPage = false;
        if (again) void reloadListInPlace();
      }
    }
  }

  // ----- Detail data ---------------------------------------------------------

  let detailKind = $state<'release' | 'track' | 'artist' | null>(null);
  let detailData = $state<any>(null);

  // Playlist view has no track-detail pane, but clicking an artist/release link
  // opens a dedicated detail on the right (reusing ReleaseDetail/ArtistDetail).
  let plDetail = $state<{ kind: 'artist' | 'release'; data: any } | null>(null);

  async function openPlaylistEntity(kind: 'artist' | 'release', id: string) {
    const url =
      kind === 'artist'
        ? `/api/library/artists/${encodeURIComponent(id)}`
        : `/api/library/releases/${encodeURIComponent(id)}`;
    const res = await fetch(url);
    if (res.ok) plDetail = { kind, data: await res.json() };
  }

  /**
   * PlayerBar artwork click. Both surfaces already have a right-hand detail
   * pane, they just reach it differently: the playlist view keeps its own
   * `plDetail` (track rows there deliberately open no detail), everything else
   * goes through the normal `?id` selection. No-op when it is already open, so
   * clicking the art repeatedly does not refetch or steal focus.
   */
  function openReleaseFromPlayer(releaseId: string) {
    if (isPlaylistView) {
      if (plDetail?.kind === 'release' && plDetail.data?.release?.id === releaseId) return;
      openPlaylistEntity('release', releaseId);
      return;
    }
    if (explorerState.id === releaseId) return;
    explorerState.setEntity(releaseId);
  }
  // While a session is open it can be minimized to a floating pill so the user
  // can keep browsing; the recorder store keeps capturing regardless.

  // Bumped by every detail load: a slower, older load (the library probe can
  // take three requests) must not land on top of a newer one.
  let detailGen = 0;

  async function loadDetail() {
    const gen = ++detailGen;
    if (!explorerState.id) {
      detailKind = null;
      detailData = null;
      return;
    }

    // Playlist view has no detail pane — selecting a row only highlights it,
    // so skip the (now-invisible) detail fetch entirely.
    if (explorerState.nav.section === 'playlist' || explorerState.nav.section === 'stick' || explorerState.nav.section === 'hub') {
      detailKind = null;
      detailData = null;
      return;
    }

    // A Discogs hit's detail comes from the in-memory search result, not a
    // library fetch. Library ids are ULIDs and Discogs ids numbers, so an id
    // found among the hits is never a library row.
    // Untracked: the detail effect must not rerun on every keystroke (`discogsOpen` reads the query).
    const id = explorerState.id;
    if (untrack(() => discogsOpen && searchHits.some((h) => String(h.id) === id))) {
      // Look in every hit, not just the rows on screen: a version folded into
      // an undrilled master row (a deep link, or a reload) is still a valid
      // selection, and reading the displayed rows would also re-run this on
      // every keystroke in the runout filter.
      const raw = searchHits.find((h) => String(h.id) === explorerState.id);
      const hit = raw ? mapVersion(raw) : null;
      if (hit) {
        detailKind = 'release';
        detailData = {
          release: {
            id: hit.id, title: hit.title, artist: hit.artist, year: hit.year,
            cover_url: hit.coverUrl ?? null,
            country: hit.country ?? null,
            label: hit.label ?? null,
            catno: hit.catno ?? null,
            format: hit.format ?? null,
          },
          sources: hit.sources.includes('discogs')
            ? [{
                source: 'discogs',
                external_id: hit.id,
                external_url: `https://www.discogs.com/release/${hit.id}`,
                match_method: 'first_seen',
              }]
            : [],
          facets: [
            ...(hit.label ? [{ source: 'discogs', key: 'label', value: hit.label }] : []),
            ...(hit.catno ? [{ source: 'discogs', key: 'catno', value: hit.catno }] : []),
            ...(hit.country ? [{ source: 'discogs', key: 'country', value: hit.country }] : []),
          ],
          tracks: [],
          _isDiscogsSearchHit: true,
        };

        // Background fetch: enrich with pressing notes + the barcode/identifier
        // list from the full release endpoint, which the search API omits.
        // (Format/color already rides on the search hit via formats[].text.)
        const selectedId = hit.id;
        fetch(`/api/discogs/releases/${hit.id}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (!d) return;
            // Guard: only update if the user hasn't moved to a different result.
            if (explorerState.id !== selectedId || !detailData?.release) return;
            detailData = {
              ...detailData,
              notes: d.notes ?? null,
              identifiers: d.identifiers ?? [],
            };
          })
          .catch(() => {});
      }
      return;
    }

    // Probe the endpoint matching the active lens first so we don't pay an
    // extra round-trip in the common case; on 404 fall back to the others
    // (handles cases where detail kind doesn't match the lens, e.g. when an
    // ?id= URL is loaded against a later lens flip).
    const endpoints = orderedDetailEndpoints(currentEntity, explorerState.id);
    for (const { kind, url } of endpoints) {
      const res = await fetch(url);
      if (gen !== detailGen) return;
      if (res.ok) {
        const data = await res.json();
        if (gen !== detailGen) return;
        detailKind = kind;
        detailData = data;
        return;
      }
    }
    if (gen !== detailGen) return;
    detailKind = null;
    detailData = null;
  }

  function orderedDetailEndpoints(
    lens: 'releases' | 'tracks' | 'artists',
    id: string,
  ): Array<{ kind: 'release' | 'track' | 'artist'; url: string }> {
    const enc = encodeURIComponent(id);
    const all = [
      { kind: 'release' as const, url: `/api/library/releases/${enc}` },
      { kind: 'track'   as const, url: `/api/library/tracks/${enc}` },
      { kind: 'artist'  as const, url: `/api/library/artists/${enc}` },
    ];
    const preferred =
      lens === 'tracks'  ? 'track'   :
      lens === 'artists' ? 'artist'  : 'release';
    return [...all.filter((e) => e.kind === preferred), ...all.filter((e) => e.kind !== preferred)];
  }

  // ----- Computed ------------------------------------------------------------

  const selectedSource = $derived(
    explorerState.nav.section === 'sources'
      ? sources.find((s) => s.id === explorerState.nav.item) ?? null
      : null,
  );

  // The toggle is an app-wide lens, so the URL/store value is authoritative
  // everywhere — the only divergence is in render fallback below, when a
  // release-only source happens to be selected in tracks-mode (we still
  // *show* tracks-mode in the toolbar; the listview reports empty).
  //
  // Add → Discogs is the exception: Discogs search returns releases only and
  // the view hides the toggle, so it always reads as releases. The stored lens
  // is left alone (and stays in the URL), so leaving Add restores it — but
  // honouring it here showed the library's tracks with no switcher to escape.
  const currentEntity = $derived<'releases' | 'tracks' | 'artists'>(explorerState.entity);
  // Shells still read this until the Discogs block lands in the Browse list.
  const isAddView = false;

  /** The Search Discogs row shows on Browse → All whenever the search box has text. */
  const discogsAvailable = $derived(
    explorerState.nav.section === 'library' && explorerState.nav.item === 'all' && explorerState.q.trim() !== '',
  );
  /** The Discogs block is open while the search box still holds the text last searched on Discogs. */
  const discogsOpen = $derived(discogsAvailable && discogsQuery !== null && discogsQuery === explorerState.q.trim());

  /**
   * One Discogs search for what's in the search box. Results are releases, so
   * the lens switches to releases. A fresh search resets any drill-down.
   */
  async function searchDiscogs(): Promise<void> {
    if (!discogsAvailable) return;
    if (explorerState.entity !== 'releases') explorerState.setEntityKind('releases');
    drillMasterId = null;
    runoutQuery = '';
    const q = explorerState.q.trim();
    discogsQuery = q;
    discogsLoading = true;
    const gen = ++discogsGen;
    // /api/discogs/search wraps results as {results:[…]}; an error shows as no results.
    const res = await fetch(`/api/discogs/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => null);
    if (gen !== discogsGen) return;
    searchHits = !res || res.error ? [] : ((res.results ?? []) as SearchHit[]);
    discogsLoading = false;
  }
  const isSourcesView = $derived(explorerState.nav.section === 'sources');
  const isPlaylistView = $derived(explorerState.nav.section === 'playlist');
  const isAttentionView = $derived(explorerState.nav.section === 'library' && explorerState.nav.item === 'attention');
  const isStickView = $derived(explorerState.nav.section === 'stick');
  const isHubView = $derived(explorerState.nav.section === 'hub');

  /**
   * The filters the library queue is built from. These MUST mirror exactly what
   * `loadList` sends to /api/library/tracks — if they diverge, the queue's order
   * stops matching the visible list and `next` plays the wrong track.
   * Deliberately omits multi_source: `loadList` never sends it (the rail has no
   * multi-source item), so including it here would be such a divergence.
   */
  const libraryQuery = $derived({
    source: explorerState.nav.section === 'sources' ? explorerState.nav.item : browseSource(),
    q: explorerState.q || undefined,
    sort: explorerState.sort,
    genre: explorerState.nav.section === 'library' && explorerState.nav.item === 'untagged' ? undefined : explorerState.genre,
  });

  // ----- Add → Discogs master grouping ---------------------------------------

  // One shape for both row kinds: master rows carry the version-only fields as
  // null (they're never selected as a release — clicking drills instead), so
  // the list and detail lookups stay free of union narrowing.
  interface AddItem {
    id: string;
    title: string;
    artist: string;
    year: number | null;
    country: string | null;
    label: string | null;
    catno: string | null;
    format: string | null;
    thumbUrl: string | null;
    coverUrl: string | null;
    sources: string[];
    _isDiscogsSearchHit: boolean;
    isMaster?: boolean;
    versionCount?: number;
    yearLabel?: string | null;
    /** Runout lines that matched the version filter, for display. */
    runoutMatch?: string[];
  }

  /** One Discogs search hit → the ReleaseItem shape the listview renders. */
  function mapVersion(h: SearchHit): AddItem {
    return {
      id: String(h.id),
      title: h.title,
      artist: h.artist,
      year: h.year ?? null,
      country: h.country ?? null,
      label: h.label ?? null,
      catno: h.catno ?? null,
      format: h.format ?? null,
      thumbUrl: h.thumb ?? null,
      coverUrl: h.coverImage ?? null,
      sources: collection.has(h.id) ? ['discogs'] : [],
      _isDiscogsSearchHit: true,
    };
  }

  const masterGroups = $derived(groupByMaster(searchHits));
  const drilledMaster = $derived(
    drillMasterId !== null
      ? masterGroups.find((g) => g.masterId === drillMasterId) ?? null
      : null,
  );

  // The rows shown in Add → Discogs: master rows + singletons at the top level,
  // or a master's versions once drilled in. Owned state reads `collection` so it
  // stays live across add/remove without manual row patching.
  const addItems = $derived.by<AddItem[]>(() => {
    if (drilledMaster) {
      if (!runoutQuery.trim()) return drilledMaster.versions.map(mapVersion);
      // Versions whose runouts haven't loaded yet are left out rather than
      // shown unfiltered; the status line says how many are still pending.
      return drilledMaster.versions.flatMap((v) => {
        const entry = runouts.get(v.id);
        if (!entry?.ok) return [];
        const matched = matchRunout(runoutQuery, entry.lines);
        if (!matched) return [];
        return [{ ...mapVersion(v), runoutMatch: matched.map((l) => l.value) }];
      });
    }
    return masterGroups.map((g) =>
      g.isMaster
        ? {
            id: g.key, // 'master:<id>' — onAddRowSelect drills instead of selecting
            title: g.title,
            artist: g.artist,
            year: null,
            country: null,
            label: null,
            catno: null,
            format: null,
            thumbUrl: g.thumb,
            coverUrl: null,
            sources: g.versions.some((v) => collection.has(v.id)) ? ['discogs'] : [],
            _isDiscogsSearchHit: false,
            isMaster: true,
            versionCount: g.versionCount,
            yearLabel: g.yearLabel,
          }
        : mapVersion(g.versions[0]),
    );
  });

  /** Row click in Add → Discogs: drill into a master, else select the release. */
  function onAddRowSelect(id: string) {
    if (id.startsWith('master:')) {
      drillMasterId = Number(id.slice('master:'.length));
      runoutQuery = '';
      explorerState.setEntity(null);
    } else {
      explorerState.setEntity(id);
    }
  }

  /** Leave a master's version list, back to the master-level results. */
  function popDrill() {
    drillMasterId = null;
    runoutQuery = '';
    explorerState.setEntity(null);
  }

  // Start loading every version's runouts as soon as a master is drilled into:
  // matching the dead wax is nearly always why you drill in, so by the time a
  // few characters are typed most of the list is ready. Leaving the list, or
  // the add view, stops the load (what's loaded stays cached).
  const drilledVersionIds = $derived(
    discogsOpen && drilledMaster ? drilledMaster.versions.map((v) => v.id) : null,
  );
  $effect(() => {
    const ids = drilledVersionIds;
    untrack(() => (ids ? runouts.load(ids) : runouts.stop()));
  });

  const runoutStatus = $derived.by(() => {
    if (!drilledVersionIds) return null;
    let loaded = 0;
    let failed = 0;
    let bare = 0;
    for (const id of drilledVersionIds) {
      const e = runouts.get(id);
      if (!e) continue;
      loaded++;
      if (!e.ok) failed++;
      else if (e.lines.length === 0) bare++;
    }
    return {
      total: drilledVersionIds.length,
      loaded,
      failed,
      bare,
      waiting: runouts.waiting,
      shown: addItems.length,
    };
  });

  // Always shown: Discogs results are releases, and pressing Search Discogs
  // switches the lens to releases itself.
  const showEntityToggle = true;

  /**
   * When a tracks-mode listview lands on a source that doesn't contribute
   * tracks (e.g. a future release-only adapter), render an explicit empty
   * state instead of pretending the list is empty for ordinary reasons.
   */
  const showReleaseOnlySourceEmpty = $derived(
    currentEntity === 'tracks'
      && isSourcesView
      && selectedSource !== null
      && !selectedSource.isStub
      && !selectedSource.contributes.includes('track'),
  );

  const toolbarPlaceholder = $derived.by(() => {
    const n = unfilteredTotal;
    const noun = currentEntity === 'tracks' ? 'track' : currentEntity === 'artists' ? 'artist' : 'release';
    if (n === null) return `Search ${noun}s…`;
    return `Search ${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}…`;
  });

  const discogsSearchUrl = $derived.by(() => {
    if (!discogsOpen) return null;
    const q = explorerState.q.trim();
    return `https://www.discogs.com/search?q=${encodeURIComponent(q)}&type=all`;
  });

  const toolbarMeta = $derived.by(() => {
    const noun =
      currentEntity === 'tracks'  ? 'tracks'
      : currentEntity === 'artists' ? 'artists'
      : 'releases';
    return `${listTotal.toLocaleString()} ${noun}`;
  });

  // ----- Reactive triggers ---------------------------------------------------

  const genreKey = $derived.by(() => {
    const p = new URLSearchParams();
    genreFilterToParams(explorerState.genre, p);
    return p.toString();
  });

  const formatKey = $derived(`${explorerState.format.vinyl}:${explorerState.format.digital}`);

  // A boolean, not the array: refreshing the source list (counts, last sync)
  // must not count as a navigation and reset the list to its first page.
  const sourcesReady = $derived(sources.length > 0);

  // Reload list when nav or entity changes. Query changes are handled by the
  // debounced onQueryChange callback below — reading explorerState.q here would
  // fire a fetch on every keystroke, bypassing the SearchBar debounce entirely.
  $effect(() => {
    explorerState.nav.section;
    explorerState.nav.item;
    currentEntity;
    // A string key, not the object: a new-but-equal filter must not refetch.
    genreKey;
    formatKey;
    if (!sourcesReady) return; // wait until source meta is loaded
    untrack(() => loadList(true));
  });

  // Reload detail when id changes.
  $effect(() => {
    explorerState.id;
    loadDetail();
  });

  // Load the open playlist when a playlist rail item is selected (or switched).
  $effect(() => {
    if (explorerState.nav.section !== 'playlist') return;
    const id = explorerState.nav.item;
    untrack(() => playlists.loadPlaylist(id));
  });

  // Close the playlist link-detail when the rail selection changes.
  $effect(() => {
    explorerState.nav.section;
    explorerState.nav.item;
    untrack(() => { plDetail = null; discogsQuery = null; });
  });

  // ----- URL sync ------------------------------------------------------------

  $effect(() => {
    // Read every reactive field into locals so Svelte's tracker captures each
    // signal directly. Calling explorerState.serialize() inside a method call
    // and using an intermediate $derived both have subtle tracking gaps in
    // Svelte 5 with class-state singletons — reading primitives into locals is
    // the most reliable pattern.
    const navSection = explorerState.nav.section;
    const navItem = explorerState.nav.item;
    const id = explorerState.id;
    const q = explorerState.q;
    const entity = explorerState.entity;
    const genre = genreKey;
    const vinyl = explorerState.format.vinyl;
    const digital = explorerState.format.digital;
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams();
    if (`${navSection}:${navItem}` !== 'library:all') params.set('nav', `${navSection}:${navItem}`);
    if (id) params.set('id', id);
    if (q) params.set('q', q);
    if (entity !== 'releases') params.set('entity', entity);
    for (const [k, v] of new URLSearchParams(genre)) params.append(k, v);
    formatFilterToParams({ vinyl, digital }, params);
    const search = params.toString() ? `?${params.toString()}` : '';
    history.replaceState(history.state, '', `${location.pathname}${search}`);
  });

  // ----- Mount ---------------------------------------------------------------

  onMount(async () => {
    explorerState.hydrate(page.url.searchParams);
    await Promise.all([loadSourcesAndCounts(), collection.load(), playlists.loadList(), genresStore.load()]);
    // An old Add → Discogs link was a Discogs search: run it once on arrival,
    // then reload the detail so a `?id=` hit is selected once its hit exists.
    if (explorerState.discogsOnArrival) {
      explorerState.discogsOnArrival = false;
      if (discogsAvailable) {
        await searchDiscogs();
        await loadDetail();
      }
    }
  });

  // ----- Add → Discogs CTA ---------------------------------------------------


  let addSubmitting = $state(false);
  async function handleAdd() {
    if (!detailData?._isDiscogsSearchHit) return;
    const hit = addItems.find((it) => it.id === explorerState.id);
    if (!hit) return;
    addSubmitting = true;
    try {
      const res = await fetch('/api/discogs/collection/add', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          releaseId: Number(hit.id),
          title: hit.title,
          artist: hit.artist,
          year: hit.year,
          country: hit.country,
          label: hit.label,
          catno: hit.catno,
          thumbUrl: hit.thumbUrl,
          coverUrl: hit.coverUrl,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        session.add({
          releaseId: Number(hit.id),
          instanceId: data.instanceId,
          title: hit.title,
          artist: hit.artist,
          addedAt: Date.now(),
        });
        collection.markAdded(Number(hit.id));
        // The list's owned dots are derived from `collection`, so markAdded
        // above refreshes the row — no manual list patch needed.
        detailData = {
          ...detailData,
          sources: [
            {
              source: 'discogs',
              external_id: hit.id,
              external_url: `https://www.discogs.com/release/${hit.id}`,
              match_method: 'first_seen',
            },
          ],
        };
        toast.show('Added', { kind: 'success' });
      } else {
        toast.show('Could not add. Try again.', { kind: 'error' });
      }
    } finally {
      addSubmitting = false;
    }
  }

  async function handleUndo() {
    const last = session.last;
    if (!last) return;
    await removeFromDiscogs(last.releaseId, last.instanceId, 'Undone');
  }

  /**
   * Remove a release from the user's Discogs collection. Works whether the
   * release was added this session (we pass the known instance_id) or was
   * loaded from a prior sync (server falls back to the stored instanceIds
   * facet).
   */
  async function handleRemove(discogsReleaseId: number) {
    const last = session.last;
    const instanceId = last?.releaseId === discogsReleaseId ? last.instanceId : undefined;
    await removeFromDiscogs(discogsReleaseId, instanceId, 'Removed from Discogs collection');
  }

  async function removeFromDiscogs(
    discogsReleaseId: number,
    instanceIdHint: number | undefined,
    successToast: string,
  ) {
    try {
      const body: { releaseId: number; instanceId?: number } = { releaseId: discogsReleaseId };
      if (instanceIdHint != null) body.instanceId = instanceIdHint;
      const res = await fetch('/api/discogs/collection/remove', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        if (instanceIdHint != null) session.removeById(discogsReleaseId, instanceIdHint);
        collection.markRemoved(discogsReleaseId);
        // The affected row in listItems is whichever has the same id as the
        // currently-selected detail (works for both search-hit rows, where id
        // is the Discogs id, and library rows, where id is the local ULID).
        const selectedId = detailData?.release?.id;
        if (selectedId != null) {
          listItems = listItems.map((it) =>
            it.id === selectedId
              ? { ...it, sources: (it.sources as string[]).filter((s) => s !== 'discogs') }
              : it,
          );
        }
        if (detailData) {
          detailData = {
            ...detailData,
            sources: (detailData.sources as any[]).filter((s: any) => s.source !== 'discogs'),
          };
        }
        toast.show(successToast);
      } else {
        const err = await res.json().catch(() => ({}));
        toast.show((err && err.message) || 'Could not remove. Try again.', { kind: 'error' });
      }
    } catch {
      toast.show('Could not remove. Network error.', { kind: 'error' });
    }
  }

  // ----- Sync chip -----------------------------------------------------------

  // Bumped after each manual sync so SyncRunHistory refetches.
  let syncRunsReloadKey = $state(0);

  async function handleSync() {
    if (!selectedSource || selectedSource.isStub || syncing) return;
    syncing = selectedSource.id;
    try {
      await fetch(`/api/sources/${selectedSource.id}/sync`, { method: 'POST' });
      await loadSourcesAndCounts();
      await loadList(true);
      void genresStore.load(true);
      syncRunsReloadKey++;
    } finally {
      syncing = null;
    }
  }

  /** After a sync started elsewhere (connecting the Music library) finishes. */
  async function reloadAfterSync() {
    await loadSourcesAndCounts();
    await loadList(true);
    void genresStore.load(true);
    // A sync re-attaches playlist entries whose tracks moved: counts and covers change (BOO-246).
    void playlists.loadList();
    syncRunsReloadKey++;
  }

  // ----- Scanner popover -----------------------------------------------------

  // Grid is the default for releases — cover art is the fastest way to find a
  // record. Not persisted, so it resets to grid on reload.

  // ----- Source meta for detail panes ----------------------------------------

  const sourceMetaForDetail = $derived(
    sources.map((s) => ({ id: s.id, name: s.name, isStub: s.isStub })),
  );

  // ----- Detail-pane CTA (Add / Remove) --------------------------------------

  /**
   * Unified CTA payload for ReleaseDetail. Three states:
   *  - Already in Discogs collection → quiet "✓ In your Discogs collection — undo" row.
   *  - Discogs search hit not yet owned → primary "+ Add to Discogs collection".
   *  - Otherwise → null.
   */
  const releaseDetailCta = $derived.by(() => {
    if (!detailData?.release) return null;
    const discogsLink = (detailData.sources ?? []).find((s: any) => s.source === 'discogs');
    if (discogsLink) {
      const discogsReleaseId = detailData._isDiscogsSearchHit
        ? Number(detailData.release.id)
        : Number(discogsLink.external_id);
      if (!Number.isFinite(discogsReleaseId)) return null;
      return {
        variant: 'quiet' as const,
        label: '✓ In your Discogs collection — undo',
        onClick: () => handleRemove(discogsReleaseId),
      };
    }
    if (detailData._isDiscogsSearchHit) {
      return {
        variant: 'primary' as const,
        label: '+ Add to Discogs collection',
        kbdHint: '⏎',
        onClick: handleAdd,
      };
    }
    return null;
  });


  /**
   * Mark a release vetted (or un-vetted) and, when working the Unvetted queue,
   * open the next release automatically.
   *
   * The advance is scoped to the queue on purpose: doing it everywhere would
   * hijack navigation mid-browse. Inside the queue it is what makes a
   * ~1,400-release grind survivable — without it you pay an extra navigation
   * gesture a thousand-odd times.
   */
  async function vetAndAdvance(releaseId: string, next = true) {
    const inQueue =
      explorerState.nav.section === 'library' && explorerState.nav.item === 'unvetted';
    const advancing = inQueue && next;

    // Everything that touches reactive state happens synchronously, before the
    // await. State mutated in the async continuation does not reach the
    // URL-sync effect — the list and `?id` update internally but the URL and
    // the rendered rows stay on the previous value. Doing it up front is also
    // the right UX: the store is already optimistic, so the release should
    // leave the queue on click, not one round-trip later.
    let successor: { id: string } | null = null;
    if (advancing) {
      const idx = listItems.findIndex((it) => it.id === releaseId);
      successor = idx >= 0 ? (listItems[idx + 1] ?? listItems[idx - 1] ?? null) : null;

      // Drop it from the queue in place rather than refetching — a refetch
      // would reset scroll position after every single release.
      listItems = listItems.filter((it) => it.id !== releaseId);
      listTotal = Math.max(0, listTotal - 1);
      explorerState.setEntity(successor ? successor.id : null);
    }

    // The progress meter is exact without a round-trip: vetting moves exactly
    // one release out of the unvetted set.
    counts = {
      ...counts,
      unvettedReleases: Math.max(0, counts.unvettedReleases + (next ? -1 : 1)),
    };

    await annotations.toggleVetted(releaseId, next);

    // Top up if removals have drained the buffer below a screenful.
    if (advancing && listItems.length < 20 && listHasMore) void loadList(false);
  }
  /**
   * Set (file) or clear (null) a release's hand-picked cover, then show the
   * result wherever the release is on screen: the detail pane, a playlist's
   * link pane, and its row/card in the list.
   */
  async function setReleaseCover(releaseId: string, file: File | null) {
    let url: string | null = null;
    if (file) {
      const body = new FormData();
      body.append('file', file);
      const res = await fetch(`/api/library/releases/${encodeURIComponent(releaseId)}/cover`, { method: 'POST', body });
      if (!res.ok) { toast.show(res.status === 413 ? 'Image too large (max 10MB)' : 'Couldn’t set the cover', { kind: 'error' }); return; }
      url = (await res.json()).coverUrl;
    } else {
      const res = await fetch(`/api/library/releases/${encodeURIComponent(releaseId)}/cover`, { method: 'DELETE' });
      if (!res.ok) { toast.show('Couldn’t remove the cover', { kind: 'error' }); return; }
    }
    const patch = { thumb_url: url, cover_url: url, cover_override: url };
    if (detailData?.release?.id === releaseId) detailData = { ...detailData, release: { ...detailData.release, ...patch } };
    if (plDetail?.kind === 'release' && plDetail.data?.release?.id === releaseId) {
      plDetail = { kind: 'release', data: { ...plDetail.data, release: { ...plDetail.data.release, ...patch } } };
    }
    listItems = listItems.map((it) => (it.id === releaseId ? { ...it, thumbUrl: url, coverUrl: url, thumb_url: url, cover_url: url } : it));
    if (!file) toast.show('Custom cover removed — the original returns on the next sync');
  }

  /**
   * Rename a managed release: the names go into its files (BOO-112). A name
   * that is the record's Discogs copy merges the two, and the release lives on
   * under the surviving id, so each pane showing it reloads by that id and the
   * merged-away row leaves the list. Returns the reason when it can't be done.
   */
  async function renameRelease(releaseId: string, next: { title: string; artist: string; year: number | null }): Promise<string | null> {
    const res = await fetch(`/api/library/releases/${encodeURIComponent(releaseId)}/name`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(next),
    });
    if (!res.ok) return (await res.json().catch(() => null))?.error ?? 'Couldn’t rename.';
    const { releaseId: id, mergedId } = (await res.json()) as { releaseId: string; mergedId: string | null };
    const gone = new Set([releaseId, mergedId].filter((x): x is string => !!x && x !== id));
    const detail = await (await fetch(`/api/library/releases/${encodeURIComponent(id)}`)).json();
    const shown = (rid: string | undefined) => rid === releaseId || (!!rid && gone.has(rid)) || rid === id;
    if (shown(detailData?.release?.id)) {
      if (explorerState.id !== id) explorerState.setEntity(id);
      detailData = detail;
    }
    if (plDetail?.kind === 'release' && shown(plDetail.data?.release?.id)) plDetail = { kind: 'release', data: detail };
    listItems = listItems
      .filter((it) => !gone.has(it.id))
      .map((it) => (it.id === id ? { ...it, title: detail.release.title, artist: detail.release.artist } : it));
    if (playlists.openPlaylist) void playlists.loadPlaylist(playlists.openPlaylist.id);
    toast.show(mergedId ? 'Renamed, and merged with the Discogs copy' : 'Renamed', { kind: 'success' });
    return null;
  }

  /** Rename a managed track (title and artist, written into its file). Returns the reason when it can't be done. */
  async function renameTrack(trackId: string, next: { title: string; artist: string }): Promise<string | null> {
    const res = await fetch(`/api/library/tracks/${encodeURIComponent(trackId)}/name`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(next),
    });
    if (!res.ok) return (await res.json().catch(() => null))?.error ?? 'Couldn’t rename.';
    if (detailKind === 'track' && detailData?.track?.id === trackId) {
      detailData = { ...detailData, track: { ...detailData.track, title: next.title, artist: next.artist } };
    }
    listItems = listItems.map((it) => (it.id === trackId ? { ...it, title: next.title, artist: next.artist } : it));
    toast.show('Renamed', { kind: 'success' });
    return null;
  }

  /**
   * Tag a release from the playlist view's detail pane (plDetail), which has
   * no queue to advance — save, then reload that pane.
   */
  async function tagPlaylistRelease(releaseId: string, tags: { genres: string[]; styles: string[] } | null) {
    const res = await fetch(`/api/library/releases/${encodeURIComponent(releaseId)}/genres`, {
      method: tags ? 'PUT' : 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: tags ? JSON.stringify(tags) : undefined,
    });
    if (!res.ok) { toast.show('Couldn’t save tags', { kind: 'error' }); return; }
    void genresStore.load(true);
    if (plDetail?.kind === 'release' && plDetail.data?.release?.id === releaseId) {
      plDetail = { kind: 'release', data: { ...plDetail.data, ...(await res.json()) } };
    }
  }

  /**
   * Save a release's hand-set genres/styles and, when working the Untagged
   * queue, open the next release — the same shape as `vetAndAdvance`, for the
   * same reasons. Only a save that gives the release a genre takes it out of
   * the queue; styles alone leave it untagged.
   */
  async function tagAndAdvance(releaseId: string, tags: { genres: string[]; styles: string[] } | null) {
    const inQueue =
      explorerState.nav.section === 'library' && explorerState.nav.item === 'untagged';
    const leaves = inQueue && !!tags?.genres.length;

    // Reactive mutations before the await — see vetAndAdvance.
    if (leaves) {
      const idx = listItems.findIndex((it) => it.id === releaseId);
      const successor = idx >= 0 ? (listItems[idx + 1] ?? listItems[idx - 1] ?? null) : null;
      listItems = listItems.filter((it) => it.id !== releaseId);
      listTotal = Math.max(0, listTotal - 1);
      counts = { ...counts, untaggedReleases: Math.max(0, counts.untaggedReleases - 1) };
      explorerState.setEntity(successor ? successor.id : null);
    }

    const res = await fetch(`/api/library/releases/${encodeURIComponent(releaseId)}/genres`, {
      method: tags ? 'PUT' : 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: tags ? JSON.stringify(tags) : undefined,
    });
    if (!res.ok) {
      toast.show('Couldn’t save tags', { kind: 'error' });
      return;
    }
    const saved = (await res.json()) as { genres: string[]; styles: string[]; genreOrigin: string | null };
    void genresStore.load(true);

    // Reflect the save wherever the release is still on screen.
    listItems = listItems.map((it) => (it.id === releaseId ? { ...it, styles: saved.styles } : it));
    if (detailData?.release?.id === releaseId) detailData = { ...detailData, ...saved };
    if (!leaves) {
      // Outside the queue the count still moves (tagging, or clearing an override).
      void fetch('/api/library/releases?untagged=1&limit=1').then((r) => r.json()).then((d) => {
        counts = { ...counts, untaggedReleases: d.total ?? counts.untaggedReleases };
      });
    }
    if (leaves && listItems.length < 20 && listHasMore) void loadList(false);
  }


  return {
    get sources() { return sources; },
    get counts() { return counts; },
    get syncing() { return syncing; },
    get listItems() { return listItems; },
    get listTotal() { return listTotal; },
    get listHasMore() { return listHasMore; },
    get detailKind() { return detailKind; },
    get detailData() { return detailData; },
    get plDetail() { return plDetail; },
    get selectedSource() { return selectedSource; },
    get currentEntity() { return currentEntity; },
    get isAddView() { return isAddView; },
    get discogsQuery() { return discogsQuery; },
    get discogsOpen() { return discogsOpen; },
    get discogsAvailable() { return discogsAvailable; },
    get discogsLoading() { return discogsLoading; },
    get isSourcesView() { return isSourcesView; },
    get isPlaylistView() { return isPlaylistView; },
    get isAttentionView() { return isAttentionView; },
    get isStickView() { return isStickView; },
    get isHubView() { return isHubView; },
    get libraryQuery() { return libraryQuery; },
    get drilledMaster() { return drilledMaster; },
    get addItems() { return addItems; },
    get runoutQuery() { return runoutQuery; },
    set runoutQuery(v: string) { runoutQuery = v; },
    get runoutStatus() { return runoutStatus; },
    get showEntityToggle() { return showEntityToggle; },
    get showReleaseOnlySourceEmpty() { return showReleaseOnlySourceEmpty; },
    get toolbarPlaceholder() { return toolbarPlaceholder; },
    get discogsSearchUrl() { return discogsSearchUrl; },
    get toolbarMeta() { return toolbarMeta; },
    get syncRunsReloadKey() { return syncRunsReloadKey; },
    get sourceMetaForDetail() { return sourceMetaForDetail; },
    get releaseDetailCta() { return releaseDetailCta; },

    // Markup closes the playlist link-detail; a getter alone is not assignable.
    closePlDetail() { plDetail = null; },

    loadList,
    openPlaylistEntity,
    openReleaseFromPlayer,
    onAddRowSelect,
    popDrill,
    searchDiscogs,
    handleUndo,
    handleSync,
    reloadAfterSync,
    reloadCounts: loadSourcesAndCounts,
    /** Refetch the open detail (the cloud's live updates). */
    reloadDetail: loadDetail,
    reloadListInPlace,
    vetAndAdvance,
    tagAndAdvance,
    tagPlaylistRelease,
    setReleaseCover,
    renameRelease,
    renameTrack,
  };
}
