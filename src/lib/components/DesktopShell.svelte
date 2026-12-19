<script lang="ts">
  import Rail from './Rail.svelte';
  import ListviewToolbar from './ListviewToolbar.svelte';
  import GenreFilterBar from './GenreFilterBar.svelte';
  import { isEmptyGenreFilter } from '$lib/genreFilter';
  import ReleaseList from './ReleaseList.svelte';
  import ReleaseGrid from './ReleaseGrid.svelte';
  import TrackList from './TrackList.svelte';
  import ArtistList from './ArtistList.svelte';
  import ReleasePane from './ReleasePane.svelte';
  import TrackDetail from './TrackDetail.svelte';
  import ArtistDetail from './ArtistDetail.svelte';
  import EmptyState from './EmptyState.svelte';
  import Scanner from './Scanner.svelte';
  import DiscogsBlock from './DiscogsBlock.svelte';
  import PlaylistView from './PlaylistView.svelte';
  import GigView from './GigView.svelte';
  import CratePanel from './CratePanel.svelte';
  import Player from './Player.svelte';
  import PlayerBar from './PlayerBar.svelte';
  import Deck from './deck/Deck.svelte';
  import RecordSession from './RecordSession.svelte';
  import AttentionView from './AttentionView.svelte';
  import StickView from './StickView.svelte';
  import SourceModal from './hub/SourceModal.svelte';
  import LibraryHub from './hub/LibraryHub.svelte';
  import BackupNudge from './BackupNudge.svelte';
  import FirstVisitNote from './firstrun/FirstVisitNote.svelte';
  import { noteFor } from '$lib/firstRun';
import RecordingPill from './RecordingPill.svelte';
  import { firstRun } from '$lib/stores/firstRun.svelte';
  import { usage } from '$lib/stores/usage.svelte';
  import UsageQuestion from './usage/UsageQuestion.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';
  import { importSummary } from '$lib/playlistImport';
  import { statusBar } from '$lib/stores/statusBar.svelte';
  import { collection } from '$lib/stores/collection.svelte';
  import { onMount, untrack } from 'svelte';
  import { explorerState } from '$lib/stores/explorerState.svelte';
  import { playlists } from '$lib/stores/playlists.svelte';
  import { toast } from '$lib/stores/toast.svelte';
  import { dropMessage } from '$lib/dropMessage';
  import { createExplorerController } from '$lib/stores/explorerController.svelte';

  const c = createExplorerController();

  // Read-through aliases so the markup below is unchanged from when this
  // was Explorer.svelte. $derived (not destructuring) because the controller
  // exposes getters — a plain const would snapshot the value once.
  const sources = $derived(c.sources);
  const counts = $derived(c.counts);
  const listItems = $derived(c.listItems);
  const listTotal = $derived(c.listTotal);
  const listHasMore = $derived(c.listHasMore);
  const detailKind = $derived(c.detailKind);
  const detailData = $derived(c.detailData);
  const plDetail = $derived(c.plDetail);
  const selectedSource = $derived(c.selectedSource);
  const currentEntity = $derived(c.currentEntity);
  const isSourcesView = $derived(c.isSourcesView);
  const isPlaylistView = $derived(c.isPlaylistView);
  const isAttention = $derived(c.isAttentionView);
  const isStick = $derived(c.isStickView);
  const isHub = $derived(c.isHubView);
  // A gig always has a right pane: the crate, or a crate record's tracklist.
  const isGig = $derived(isPlaylistView && !!playlists.openPlaylist?.isGig);
  // Browse has no detail pane until something is picked (BOO-334): the list
  // takes the whole width, and the pane opens on a release, track or artist.
  const isBrowse = $derived(!isPlaylistView && !isAttention && !isStick && !isHub);
  const browseDetailOpen = $derived(isBrowse && !!explorerState.id);

  // Opening or closing the pane narrows or widens the list, and the grid
  // reflows. Keep the picked row where it was on screen, so the list doesn't
  // jump out from under the pointer.
  let middleEl: HTMLElement | undefined = $state();
  let lastBrowseId: string | null = null;
  let anchor: { id: string; top: number } | null = null;
  function rowFor(id: string): HTMLElement | null {
    return middleEl?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;
  }
  $effect.pre(() => {
    void browseDetailOpen;
    untrack(() => {
      const id = explorerState.id ?? lastBrowseId;
      const el = id ? rowFor(id) : null;
      anchor = id && el ? { id, top: el.getBoundingClientRect().top } : null;
    });
  });
  $effect(() => {
    void browseDetailOpen;
    untrack(() => {
      if (anchor) {
        const el = rowFor(anchor.id);
        const scroller = el?.closest<HTMLElement>('.body, .grid-body');
        if (el && scroller) {
          scroller.scrollTop += el.getBoundingClientRect().top - anchor.top;
          el.scrollIntoView({ block: 'nearest' });
        }
        anchor = null;
      }
      lastBrowseId = explorerState.id;
    });
  });

  async function addToGig(trackId: string) {
    const open = playlists.openPlaylist;
    if (!open) return;
    const { added, sectionName } = await playlists.addTrack(open.id, trackId);
    toast.show(added ? 'Added to Unsorted' : `Already in ${sectionName}`, { kind: added ? 'success' : 'info' });
  }
  const libraryQuery = $derived(c.libraryQuery);
  const showEntityToggle = $derived(c.showEntityToggle);
  const showReleaseOnlySourceEmpty = $derived(c.showReleaseOnlySourceEmpty);
  const toolbarPlaceholder = $derived(c.toolbarPlaceholder);
  const discogsSearchUrl = $derived(c.discogsSearchUrl);
  const sourceMetaForDetail = $derived(c.sourceMetaForDetail);
  const releaseDetailCta = $derived(c.releaseDetailCta);

  const loadList = c.loadList;
  const openPlaylistEntity = c.openPlaylistEntity;
  const openReleaseFromPlayer = c.openReleaseFromPlayer;

  // Desktop-only view state: no controller logic reads these, and MobileShell
  // will want its own.
  let scannerOpen = $state(false);
  // Grid is the default for releases — cover art is the fastest way to find a
  // record. Not persisted, so it resets to grid on reload.
  let releaseView = $state<'list' | 'grid'>('grid');
  let recordingRelease = $state<{ id: string; title: string; artist: string } | null>(null);
  // While a session is open it can be minimized to a floating pill so the user
  // can keep browsing; the recorder store keeps capturing regardless.
  let recordingMinimized = $state(false);
  // Needs attention's own detail pane: the release a duplicate copy is on.
  // Its own state, like a playlist's, so the list there keeps its place.
  let attnDetail = $state<{ id: string; data: any } | null>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  async function openAttentionRelease(id: string) {
    if (attnDetail?.id === id) return;
    const res = await fetch(`/api/library/releases/${encodeURIComponent(id)}`);
    if (res.ok) attnDetail = { id, data: await res.json() };
  }
  $effect(() => { if (!isAttention) attnDetail = null; });

  // The title bar's status icons belong to this shell: the phone layout, pairing and the dev pages have none.
  onMount(() => {
    statusBar.available = true;
    return () => {
      statusBar.available = false;
      statusBar.close();
    };
  });

  // A new DJ's first visit to each part of the app. The open playlist can still be the last one while the next loads.
  const note = $derived.by(() => {
    const key = noteFor(explorerState.nav, isGig && playlists.openPlaylist?.id === explorerState.nav.item);
    return key && firstRun.view?.step === 'done' && firstRun.view.notes.includes(key) ? key : null;
  });

  // Asked once, here, of anyone whose first run was before the question existed (BOO-243).
  const asksUsage = $derived(isBrowse && firstRun.view?.step === 'done' && firstRun.view.askUsage && !usage.answered);

  // Continue can be pressed with music still arriving: Browse fills in as it lands.
  onMount(() => firstRun.follow());
  // So can playlists picked while connecting iTunes; its own window says how they did when it's open.
  let playlistsWere = musicLibrary.pick.kind;
  $effect(() => {
    const { pick } = musicLibrary;
    if (playlistsWere === 'importing' && hub.modal?.key !== 'apple-music') {
      if (pick.kind === 'done') toast.show(importSummary(pick.summary), { kind: 'success', duration: 6000 });
      if (pick.kind === 'problem') toast.show('Your iTunes playlists didn’t come over. You can import them from iTunes in Settings.', { kind: 'error', duration: 8000 });
    }
    playlistsWere = pick.kind;
  });

  onMount(() => {
    // A hub sync or a newly connected source refreshes the rail counts, the list, genres and the collection marks.
    hub.afterSync = () => { void c.reloadAfterSync(); void collection.load(); };
  });
  // Sources left the desktop sidebar: their panels and history live in Your library's modals.
  $effect(() => {
    if (explorerState.nav.section === 'sources') explorerState.setNav({ section: 'hub', item: 'library' });
  });
  // Searching Discogs from Browse needs a working key; until then its row offers to connect.
  const discogsConnected = $derived(hub.summary?.sources.discogs.connected !== false && hub.discogsProblem === null);
  const browseAll = $derived(explorerState.nav.section === 'library' && explorerState.nav.item === 'all');

  /** A barcode fills the search box, searches the library and runs the Discogs search at once (a barcode matches a pressing). */
  async function onScanned(code: string) {
    scannerOpen = false;
    explorerState.setQuery(code);
    await loadList(true);
    await c.searchDiscogs();
  }

  // "Save as smart playlist": the current genre/style filter (plus starred,
  // when browsing Starred) becomes a playlist that keeps itself up to date.
  let savingSmart = $state(false);
  let smartName = $state('');
  async function saveSmart() {
    const name = smartName.trim();
    savingSmart = false;
    if (!name) return;
    const { genres, styles, bpm } = explorerState.genre;
    const starred = explorerState.nav.section === 'library' && explorerState.nav.item === 'starred';
    const created = await playlists.createSmart(name, { genres, styles, ...(bpm ? { bpm } : {}), ...(starred ? { starred: true } : {}) });
    if (created) explorerState.setNav({ section: 'playlist', item: created.id });
    else toast.show('Couldn’t create the smart playlist', { kind: 'error' });
  }
</script>

{#snippet discogsBlock()}
  <DiscogsBlock {c} connected={discogsConnected} needsLogin={hub.discogsProblem !== null} onConnect={() => { explorerState.setNav({ section: 'hub', item: 'library' }); hub.open('discogs'); }} />
{/snippet}

<Player />

<div class="shell">
  <div class="explorer" class:no-detail={(isPlaylistView && !plDetail && !isGig) || (isAttention && !attnDetail) || isStick || isHub || (isBrowse && !browseDetailOpen)}>
  <Rail
    nav={explorerState.nav}
    entity={currentEntity}
    {sources}
    {counts}
    playlists={playlists.items}
    onSelect={(nav) => explorerState.setNav(nav)}
    onCreatePlaylist={async (name) => {
      const created = await playlists.create(name);
      if (created) explorerState.setNav({ section: 'playlist', item: created.id });
    }}
    onAddTrackToPlaylist={async (playlistId, trackId) => {
      const { added } = await playlists.addTrack(playlistId, trackId);
      const name = playlists.items.find((p) => p.id === playlistId)?.name ?? 'playlist';
      toast.show(added ? `Added to ${name}` : 'Already in playlist', { kind: added ? 'success' : 'info' });
    }}
    onCreateGig={async (name, minutes) => {
      const created = await playlists.createGig(name, minutes);
      if (created) explorerState.setNav({ section: 'playlist', item: created.id });
    }}
    folders={playlists.folders}
    onCreateFolder={(name) => playlists.createFolder(name)}
    onRenameFolder={(id, name) => playlists.renameFolder(id, name)}
    onDeleteFolder={(id) => playlists.deleteFolder(id)}
    onMovePlaylist={(playlistId, folderId) => playlists.setPlaylistFolder(playlistId, folderId)}
    onMoveFolder={(folderId, parentId) => playlists.moveFolder(folderId, parentId)}
    onCreateSmartPlaylist={async (name) => {
      const created = await playlists.createSmart(name, {});
      if (created) explorerState.setNav({ section: 'playlist', item: created.id });
    }}
    onAddReleaseToPlaylist={async (playlistId, releaseId) => {
      const name = playlists.items.find((p) => p.id === playlistId)?.name ?? 'playlist';
      toast.show(...dropMessage(await playlists.dropRelease(playlistId, releaseId), name));
    }}
  />

  <section class="middle" bind:this={middleEl}>
    {#if note}<FirstVisitNote {note} />{/if}
    {#if asksUsage}<UsageQuestion place="browse" />{/if}
    {#if isHub}
      <LibraryHub />
    {:else if isStick}
      <StickView item={explorerState.nav.item} onNavigate={(nav) => explorerState.setNav(nav)} />
    {:else if isPlaylistView && isGig}
      <GigView
        selectedId={explorerState.id}
        onTrackSelect={(id) => explorerState.setEntity(id)}
        onArtistSelect={(id) => openPlaylistEntity('artist', id)}
        onReleaseSelect={(id) => openPlaylistEntity('release', id)}
        onDeleted={() => explorerState.setNav({ section: 'library', item: 'all' })}
      />
    {:else if isPlaylistView}
      <PlaylistView
        selectedId={explorerState.id}
        onTrackSelect={(id) => explorerState.setEntity(id)}
        onArtistSelect={(id) => openPlaylistEntity('artist', id)}
        onReleaseSelect={(id) => openPlaylistEntity('release', id)}
        onDeleted={() => explorerState.setNav({ section: 'library', item: 'all' })}
      />
    {:else if isAttention}
      <AttentionView onChanged={() => { c.reloadCounts(); void hub.load(); }} openReleaseId={attnDetail?.id ?? null} onOpenRelease={openAttentionRelease} />
    {:else}
    <ListviewToolbar
      bind:query={explorerState.q}
      placeholder={toolbarPlaceholder}
      onQueryChange={() => { if (sources.length) loadList(true); }}
      showScanner={browseAll}
      onScan={() => (scannerOpen = true)}
      onSubmitAlt={() => void c.searchDiscogs()}
      showEntityToggle={showEntityToggle}
      entity={currentEntity}
      onEntityChange={(e) => explorerState.setEntityKind(e)}
      externalSearchUrl={discogsSearchUrl}
      showViewToggle={currentEntity === 'releases'}
      view={releaseView}
      onViewChange={(v) => (releaseView = v)}
      showSort={currentEntity !== 'artists'}
      sort={explorerState.sort}
      onSortChange={(s) => { explorerState.setSort(s); loadList(true); }}
      format={explorerState.formatApplies() ? explorerState.format : null}
      onFormatChange={(f) => explorerState.setFormat(f)}
    />

    {#if currentEntity !== 'artists' && !(isSourcesView && selectedSource?.isStub)
      && !(explorerState.nav.section === 'library' && explorerState.nav.item === 'untagged')}
      <GenreFilterBar value={explorerState.genre} onchange={(f) => explorerState.setGenreFilter(f)}>
        {#snippet actions()}
          {#if !isEmptyGenreFilter(explorerState.genre)}
            {#if savingSmart}
              <!-- svelte-ignore a11y_autofocus -->
              <input class="smart-name" bind:value={smartName} placeholder="Smart playlist name…" autofocus
                onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') saveSmart(); else if (e.key === 'Escape') savingSmart = false; }}
                onblur={() => (savingSmart = false)} />
            {:else}
              <button class="save-smart" onclick={() => { smartName = ''; savingSmart = true; }}>✦ save as smart playlist</button>
            {/if}
          {/if}
        {/snippet}
      </GenreFilterBar>
    {/if}

    {#if scannerOpen}
      <div class="scanner-overlay">
        <Scanner
          onDecode={(code) => void onScanned(code)}
        />
        <button class="scanner-close" onclick={() => (scannerOpen = false)}>Close (Esc)</button>
      </div>
    {/if}

    {#if explorerState.nav.section === 'library'}
      <BackupNudge />
    {/if}

    {#if isSourcesView && selectedSource?.isStub}
      <EmptyState
        title="{selectedSource.name} not yet implemented"
        detail="See the Booth Linear backlog for status. The source registry knows about this adapter; sync support hasn't been built yet."
      />
    {:else if showReleaseOnlySourceEmpty}
      <EmptyState
        title="No tracks indexed for {selectedSource?.name ?? 'this source'}"
        detail="This source only contributes releases. Switch the toolbar toggle back to Releases (or press Tab) to see them."
      />
    {:else if currentEntity === 'releases'}
      {#if releaseView === 'grid'}
        <ReleaseGrid
          draggableToGig
          items={listItems}
          total={listTotal}
          hasMore={listHasMore}
          selectedId={explorerState.id}
          onSelect={(id) => explorerState.setEntity(id)}
          loadMore={() => loadList(false)}
          footer={browseAll ? discogsBlock : undefined}
        />
      {:else}
        <ReleaseList
          draggableToGig
          items={listItems}
          total={listTotal}
          hasMore={listHasMore}
          selectedId={explorerState.id}
          onSelect={(id) => explorerState.setEntity(id)}
          loadMore={() => loadList(false)}
          footer={browseAll ? discogsBlock : undefined}
        />
      {/if}
    {:else if currentEntity === 'tracks'}
      <TrackList
        items={listItems}
        total={listTotal}
        hasMore={listHasMore}
        selectedId={explorerState.id}
        onSelect={(id) => explorerState.setEntity(id)}
        loadMore={() => loadList(false)}
        query={libraryQuery}
        footer={browseAll ? discogsBlock : undefined}
      />
    {:else}
      <ArtistList
        items={listItems}
        total={listTotal}
        hasMore={listHasMore}
        selectedId={explorerState.id}
        onSelect={(id) => explorerState.setEntity(id)}
        loadMore={() => loadList(false)}
        footer={browseAll ? discogsBlock : undefined}
      />
    {/if}
    {/if}
  </section>

  {#if isPlaylistView}
    {#if plDetail}
      <section class="right">
        <button class="pl-detail-close" onclick={() => c.closePlDetail()}>{isGig ? '← Crate' : '← Close detail'}</button>
        {#if plDetail.kind === 'release'}
          <ReleasePane
            data={plDetail.data}
            onArtistSelect={(id) => openPlaylistEntity('artist', id)}
            onAddTrack={isGig ? addToGig : undefined}
            onBpmSaved={() => { if (playlists.openPlaylist) playlists.loadPlaylist(playlists.openPlaylist.id); }}
            onSaveTags={c.tagPlaylistRelease}
            onSetCover={c.setReleaseCover}
            onRename={c.renameRelease}
            stylesFilter={false}
          />
        {:else}
          <ArtistDetail
            artist={plDetail.data.artist}
            sources={plDetail.data.sources}
            facets={plDetail.data.facets}
            releases={plDetail.data.releases}
            trackCount={plDetail.data.trackCount}
            sourceMeta={sourceMetaForDetail}
            onReleaseSelect={(id) => openPlaylistEntity('release', id)}
          />
        {/if}
      </section>
    {:else if isGig}
      <section class="right">
        <CratePanel onOpenRelease={(id) => openPlaylistEntity('release', id)} />
      </section>
    {/if}
  {:else if isAttention}
    {#if attnDetail}
      <section class="right">
        <button class="pl-detail-close" onclick={() => (attnDetail = null)}>← Close detail</button>
        <ReleasePane data={attnDetail.data} stylesFilter={false} />
      </section>
    {/if}
  {:else if isStick || isHub}
    <!-- The stick page and the library hub span the width; no detail pane. -->
  {:else if browseDetailOpen}
  <section class="right">
    <button class="pl-detail-close" onclick={() => explorerState.setEntity(null)}>← Close detail</button>
    {#if detailKind === 'release' && detailData}
      <ReleasePane
        data={detailData}
        addCta={releaseDetailCta}
        onTrackSelect={(id) => explorerState.setEntity(id)}
        onArtistSelect={(id) => explorerState.setEntity(id)}
        onVet={c.vetAndAdvance}
        onSaveTags={c.tagAndAdvance}
        onSetCover={c.setReleaseCover}
            onRename={c.renameRelease}
        autoEditTags={explorerState.nav.section === 'library' && explorerState.nav.item === 'untagged'}
        recordDisabled={recordingRelease !== null}
        onRecord={() => {
          recordingMinimized = false;
          recordingRelease = {
            id: detailData.release.id,
            title: detailData.release.title,
            artist: detailData.release.artist,
          };
        }}
      />
    {:else if detailKind === 'track' && detailData}
      <TrackDetail
        track={detailData.track}
        sources={detailData.sources}
        facets={detailData.facets}
        release={detailData.release}
        bpm={detailData.bpm}
        musicalKey={detailData.key ?? null}
        sourceMeta={sourceMetaForDetail}
        onReleaseSelect={(id) => explorerState.setEntity(id)}
        onRename={c.renameTrack}
      />
    {:else if detailKind === 'artist' && detailData}
      <ArtistDetail
        artist={detailData.artist}
        sources={detailData.sources}
        facets={detailData.facets}
        releases={detailData.releases}
        trackCount={detailData.trackCount}
        sourceMeta={sourceMetaForDetail}
        onReleaseSelect={(id) => explorerState.setEntity(id)}
      />
    {:else}
      <EmptyState title="Loading…" />
    {/if}
  </section>
  {/if}
  </div>
  <Deck />
  <SourceModal />
  <PlayerBar deckToggle onOpenRelease={(id) => (isAttention ? openAttentionRelease(id) : openReleaseFromPlayer(id))} />
</div>

{#if recordingRelease && !recordingMinimized}
  <RecordSession
    releaseId={recordingRelease.id}
    releaseTitle={recordingRelease.title}
    releaseArtist={recordingRelease.artist}
    onClose={() => {
      recordingRelease = null;
      recordingMinimized = false;
    }}
    onMinimize={() => (recordingMinimized = true)}
  />
{:else if recordingRelease && recordingMinimized}
  <RecordingPill
    release={{ title: recordingRelease.title, artist: recordingRelease.artist }}
    onExpand={() => (recordingMinimized = false)}
  />
{/if}

<style>
  .save-smart {
    background: transparent; border: 1px solid var(--accent-border); border-radius: 4px;
    color: var(--text); padding: 2px 8px; font: inherit; font-size: 11px; cursor: pointer;
  }
  .save-smart:hover { background: var(--accent-bg); }
  .smart-name {
    height: 22px; width: 180px; padding: 0 8px; background: var(--bg-input);
    border: 1px solid var(--border-strong); border-radius: 4px; font: inherit; font-size: 11px; color: var(--text);
  }
  /* Touch targets: rows are mouse-sized by default. 44px is the platform
     minimum, applied only below the mobile breakpoint. */
  @media (max-width: 768px) {
    :global(.row-btn),
    :global(.rail button),
    :global(.cols) ~ :global(.body) :global(.row) {
      min-height: 44px;
    }
  }

  .shell {
    display: flex;
    flex-direction: column;
    /* dvh, not vh: iOS Safari's URL bar shrinks the visual viewport as you
       scroll, and 100vh keeps reporting the *largest* height — which pushes
       the PlayerBar down under the browser chrome. */
    height: calc(100dvh - var(--titlebar-h));
    margin-top: var(--titlebar-h);
  }
  .explorer {
    display: grid;
    /* Detail pane grows with the window but never narrows past its old fixed
       360px. Track titles were the constraint: the pane is where they live,
       and a hardcoded width is wrong at every size except the one it was
       picked at. */
    grid-template-columns: 220px minmax(0, 1fr) clamp(360px, 24vw, 520px);
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  /* Playlist view has no detail pane — let the track list fill the width. */
  .explorer.no-detail { grid-template-columns: 220px 1fr; }
  .explorer.no-detail .middle { border-right: none; }
  .middle {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-right: 1px solid var(--border);
    position: relative;
  }
  .right {
    overflow-y: auto;
  }
  .pl-detail-close {
    display: block;
    width: 100%;
    text-align: left;
    background: var(--bg-raised);
    border: 0;
    border-bottom: 1px solid var(--border);
    color: var(--text-muted);
    font-family: inherit;
    font-size: 12px;
    padding: 8px 14px;
    cursor: pointer;
  }
  .pl-detail-close:hover { color: var(--text); }
  .scanner-overlay {
    position: absolute;
    top: 50px;
    left: 14px;
    right: 14px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 12px;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .scanner-close {
    align-self: flex-end;
    background: transparent;
    border: 1px solid var(--border-strong);
    color: var(--text-muted);
    border-radius: 4px;
    padding: 4px 9px;
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
  }
</style>
