<script lang="ts">
  import type { NavValue } from '$lib/stores/explorerState.svelte';
  import PlaylistCover from './PlaylistCover.svelte';
  import { parseLength } from '$lib/gig';
  import { buildTree, type PlaylistFolder, type TreeNode } from '$lib/playlistTree';
  import { sticks, isRunning, type StickSummary } from '$lib/stores/sticks.svelte';
  import { onMount } from 'svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup } from '$lib/stores/backup.svelte';
  import { attentionTotal, backupNeedsYou } from '$lib/hub';

  onMount(() => {
    sticks.start();
    void hub.load();
    void backup.load();
  });

  // Small badges on Your library, only when something needs the user.
  const hubAttention = $derived(hub.summary ? attentionTotal(hub.summary.attention) : 0);
  const hubBackupFlag = $derived(
    !!backup.status && !!hub.summary &&
      backupNeedsYou({ destinations: backup.status.destinations.length, daysSince: backup.status.daysSince, lastBackupAt: backup.status.lastBackupAt }, hub.summary.files.managed),
  );

  /** One line saying where a stick stands. */
  function stickStatus(s: StickSummary): string {
    if (isRunning(s.job)) return 'Syncing…';
    if (s.mounted) return s.behind > 0 || !s.lastSyncedAt ? 'Sync' : 'Up to date';
    if (!s.lastSyncedAt) return 'Not synced yet';
    return s.behind > 0 ? `${s.behind} playlist${s.behind === 1 ? '' : 's'} behind` : 'Up to date';
  }

  interface SourceWithState {
    id: string;
    name: string;
    contributes: ('track' | 'release' | 'artist')[];
    isStub: boolean;
    count: number;
    lastSyncedAt: string | null;
  }

  interface Counts {
    allReleases: number;
    allTracks: number;
    allArtists: number;
    starredTracks: number;
    unvettedReleases: number;
    untaggedReleases?: number;
    attention?: number;
  }

  let {
    nav,
    entity,
    sources,
    counts,
    playlists = [],
    onSelect,
    onCreatePlaylist,
    onAddTrackToPlaylist,
    onCreateGig,
    onAddReleaseToPlaylist,
    onCreateSmartPlaylist,
    folders = [],
    onCreateFolder,
    onRenameFolder,
    onDeleteFolder,
    onMovePlaylist,
    onMoveFolder,
  }: {
    nav: NavValue;
    entity: 'releases' | 'tracks' | 'artists';
    sources: SourceWithState[];
    counts: Counts;
    playlists?: { id: string; name: string; trackCount: number; coverUrl: string | null; mosaic: string[]; isGig?: boolean; rule?: unknown; folderId?: string | null }[];
    onSelect?: (nav: NavValue) => void;
    onCreatePlaylist?: (name: string) => void;
    onAddTrackToPlaylist?: (playlistId: string, trackId: string) => void;
    onCreateGig?: (name: string, targetMinutes: number) => void;
    onAddReleaseToPlaylist?: (playlistId: string, releaseId: string) => void;
    onCreateSmartPlaylist?: (name: string) => void;
    folders?: PlaylistFolder[];
    onCreateFolder?: (name: string) => void;
    onRenameFolder?: (id: string, name: string) => void;
    onDeleteFolder?: (id: string) => void;
    onMovePlaylist?: (playlistId: string, folderId: string | null) => void;
    onMoveFolder?: (folderId: string, parentId: string | null) => void;
  } = $props();

  const allCount = $derived(
    entity === 'tracks' ? counts.allTracks
    : entity === 'artists' ? counts.allArtists
    : counts.allReleases,
  );

  function isActive(section: string, item: string): boolean {
    return nav.section === section && nav.item === item;
  }

  function relativeTime(iso: string | null): string {
    if (!iso) return '';
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  }

  const writableSources = $derived(sources.filter((s) => s.id === 'discogs')); // TODO: derive via CollectionWritable when more writable adapters land

  let creating = $state(false);
  let newName = $state('');
  let dropTargetId = $state<string | null>(null);

  // Which "＋ New" is open: a plain playlist or a smart one (same inline input).
  let creatingSmart = $state(false);

  function submitNewPlaylist() {
    const name = newName.trim();
    if (name) (creatingFolder ? onCreateFolder : creatingSmart ? onCreateSmartPlaylist : onCreatePlaylist)?.(name);
    newName = '';
    creating = false;
    creatingSmart = false;
    creatingFolder = false;
  }

  // Folders: open or closed per browser; dragging a playlist or folder onto a
  // folder moves it there, onto a section label moves it to the top level.
  let creatingFolder = $state(false);
  const FOLDERS_KEY = 'booth.rail.folders';
  let closed = $state<Record<string, boolean>>((() => { try { return JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? '{}') ?? {}; } catch { return {}; } })());
  function toggleFolder(id: string) {
    closed = { ...closed, [id]: !closed[id] };
    try { localStorage.setItem(FOLDERS_KEY, JSON.stringify(closed)); } catch { /* per-browser nicety only */ }
  }
  let folderMenu = $state<string | null>(null);
  let folderMode = $state<'menu' | 'rename' | 'delete'>('menu');
  let renameValue = $state('');
  const PLAYLIST_DRAG = 'application/x-booth-playlist';
  const FOLDER_DRAG = 'application/x-booth-folder';
  const isMoveDrag = (e: DragEvent) => !!e.dataTransfer && (e.dataTransfer.types.includes(PLAYLIST_DRAG) || e.dataTransfer.types.includes(FOLDER_DRAG));
  function onMoveDrop(e: DragEvent, folderId: string | null) {
    if (!isMoveDrag(e)) return;
    e.preventDefault();
    dropTargetId = null;
    const playlistId = e.dataTransfer?.getData(PLAYLIST_DRAG);
    if (playlistId) { onMovePlaylist?.(playlistId, folderId); return; }
    const moving = e.dataTransfer?.getData(FOLDER_DRAG);
    if (moving && moving !== folderId) onMoveFolder?.(moving, folderId);
  }
  function openFolderMenu(id: string) {
    folderMenu = folderMenu === id ? null : id;
    folderMode = 'menu';
  }
  function submitRename(id: string) {
    const name = renameValue.trim();
    if (name) onRenameFolder?.(id, name);
    folderMenu = null;
  }

  function onPlaylistDrop(e: DragEvent, playlistId: string) {
    e.preventDefault();
    dropTargetId = null;
    const trackId = e.dataTransfer?.getData('application/x-booth-track');
    if (trackId) { onAddTrackToPlaylist?.(playlistId, trackId); return; }
    const releaseId = e.dataTransfer?.getData('application/x-booth-release');
    if (releaseId) onAddReleaseToPlaylist?.(playlistId, releaseId);
  }

  // New gig: a name and a set length. An empty length means the default three
  // hours; a length that doesn't parse keeps the form open rather than guess.
  const plainPlaylists = $derived(playlists.filter((p) => !p.isGig));
  const gigs = $derived(playlists.filter((p) => p.isGig));

  const DEFAULT_GIG_MINUTES = 180;
  let creatingGig = $state(false);
  let gigName = $state('');
  let gigLength = $state('');
  let gigLengthInvalid = $state(false);

  function submitGig() {
    const name = gigName.trim();
    if (!name) { cancelGig(); return; }
    const minutes = gigLength.trim() ? parseLength(gigLength) : DEFAULT_GIG_MINUTES;
    if (minutes == null) { gigLengthInvalid = true; return; }
    onCreateGig?.(name, minutes);
    cancelGig();
  }
  function cancelGig() {
    creatingGig = false;
    gigName = '';
    gigLength = '';
    gigLengthInvalid = false;
  }
  function gigKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); submitGig(); }
    else if (e.key === 'Escape') cancelGig();
  }
</script>

{#snippet treeNode(node: TreeNode<(typeof playlists)[number]>, depth: number)}
  {#if node.kind === 'playlist'}
    <div class="tree-row" style:padding-left="{depth * 12}px" draggable="true" role="listitem"
      ondragstart={(e) => e.dataTransfer?.setData(PLAYLIST_DRAG, node.playlist.id)}>
      {@render playlistItem(node.playlist)}
    </div>
  {:else}
    {@const f = node.folder}
    <div class="tree-row folder-row" style:padding-left="{depth * 12}px" draggable="true" role="listitem"
      ondragstart={(e) => e.dataTransfer?.setData(FOLDER_DRAG, f.id)}
      ondragover={(e) => { if (isMoveDrag(e)) { e.preventDefault(); dropTargetId = f.id; } }}
      ondragleave={() => { if (dropTargetId === f.id) dropTargetId = null; }}
      ondrop={(e) => onMoveDrop(e, f.id)}>
      <button class="item folder" class:drop-target={dropTargetId === f.id} aria-expanded={!closed[f.id]} onclick={() => toggleFolder(f.id)}>
        <span class="tri" aria-hidden="true">{closed[f.id] ? '▸' : '▾'}</span><span class="pname">{f.name}</span>
      </button>
      <button class="folder-more" aria-label="Folder actions" onclick={() => openFolderMenu(f.id)}>⋯</button>
    </div>
    {#if folderMenu === f.id}
      <div class="folder-menu" style:padding-left="{depth * 12 + 16}px">
        {#if folderMode === 'rename'}
          <!-- svelte-ignore a11y_autofocus -->
          <input class="new-playlist" bind:value={renameValue} autofocus
            onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') submitRename(f.id); else if (e.key === 'Escape') folderMenu = null; }}
            onblur={() => submitRename(f.id)} />
        {:else if folderMode === 'delete'}
          <span>Delete the folder? Its playlists move up a level.</span>
          <button class="link" onclick={() => { onDeleteFolder?.(f.id); folderMenu = null; }}>delete</button>
          <button class="link" onclick={() => (folderMenu = null)}>cancel</button>
        {:else}
          <button class="link" onclick={() => { folderMode = 'rename'; renameValue = f.name; }}>rename</button>
          <button class="link" onclick={() => (folderMode = 'delete')}>delete</button>
        {/if}
      </div>
    {/if}
    {#if !closed[f.id]}
      {#each node.children as child (child.kind === 'folder' ? child.folder.id : child.playlist.id)}
        {@render treeNode(child, depth + 1)}
      {/each}
    {/if}
  {/if}
{/snippet}

{#snippet playlistItem(p: (typeof playlists)[number])}
  <button
    class="item"
    class:active={isActive('playlist', p.id)}
    class:drop-target={dropTargetId === p.id}
    onclick={() => onSelect?.({ section: 'playlist', item: p.id })}
    ondragover={(e) => { if (p.rule) return; e.preventDefault(); dropTargetId = p.id; }}
    ondragleave={() => { if (dropTargetId === p.id) dropTargetId = null; }}
    ondrop={(e) => { if (!p.rule) onPlaylistDrop(e, p.id); }}
  >
    <PlaylistCover coverUrl={p.coverUrl} mosaic={p.mosaic} size={22} />
    <span class="pname">{#if p.rule}<span class="smart" title="Smart playlist">✦</span>{/if}{p.name}</span>
    <span class="count">{p.trackCount.toLocaleString()}</span>
  </button>
{/snippet}

<aside class="rail">
  <div class="section">
    <button class="item" class:active={isActive('hub', 'library')} onclick={() => onSelect?.({ section: 'hub', item: 'library' })}>
      <span>Your library</span>
      {#if hubAttention > 0}<span class="count attention" title="Needs attention">{hubAttention.toLocaleString()}</span>{/if}
      {#if hubBackupFlag}<span class="flag" class:alone={hubAttention === 0} title="Backups need you">!</span>{/if}
    </button>
  </div>

  <div class="section">
    <div class="label">Library</div>
    <button
      class="item"
      class:active={isActive('library', 'all')}
      onclick={() => onSelect?.({ section: 'library', item: 'all' })}
    >
      <span>All</span>
      <span class="count">{allCount.toLocaleString()}</span>
    </button>
    <button
      class="item"
      class:active={isActive('library', 'starred')}
      onclick={() => onSelect?.({ section: 'library', item: 'starred' })}
    >
      <span>Starred</span>
      <span class="count">{counts.starredTracks.toLocaleString()}</span>
    </button>
    <!-- The Unvetted count is the progress meter for working through the
         collection — it is the number that says how much is left. -->
    <button
      class="item"
      class:active={isActive('library', 'unvetted')}
      onclick={() => onSelect?.({ section: 'library', item: 'unvetted' })}
    >
      <span>Unvetted</span>
      <span class="count">{counts.unvettedReleases.toLocaleString()}</span>
    </button>
    <!-- Same idea for genres: how many records still have none. -->
    <button
      class="item"
      class:active={isActive('library', 'untagged')}
      onclick={() => onSelect?.({ section: 'library', item: 'untagged' })}
    >
      <span>Untagged</span>
      <span class="count">{(counts.untaggedReleases ?? 0).toLocaleString()}</span>
    </button>
    <!-- Problems the syncs found that need a person: missing files,
         duplicates, unreadable files. Hidden while there are none. -->
    {#if (counts.attention ?? 0) > 0 || isActive('library', 'attention')}
      <button
        class="item"
        class:active={isActive('library', 'attention')}
        onclick={() => onSelect?.({ section: 'library', item: 'attention' })}
      >
        <span>Needs attention</span>
        <span class="count attention">{(counts.attention ?? 0).toLocaleString()}</span>
      </button>
    {/if}
  </div>

  <div class="section">
    <div class="label" role="listitem" ondragover={(e) => { if (isMoveDrag(e)) e.preventDefault(); }} ondrop={(e) => onMoveDrop(e, null)}>Playlists</div>
    {#each buildTree(folders, plainPlaylists.map((p) => ({ ...p, folderId: p.folderId ?? null })), true) as node (node.kind === 'folder' ? node.folder.id : node.playlist.id)}
      {@render treeNode(node, 0)}
    {/each}
    {#if creating}
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="new-playlist"
        bind:value={newName}
        placeholder={creatingFolder ? 'Folder name…' : creatingSmart ? 'Smart playlist name…' : 'Playlist name…'}
        autofocus
        onkeydown={(e) => {
          if (e.key === 'Enter') submitNewPlaylist();
          else if (e.key === 'Escape') { e.stopPropagation(); newName = ''; creating = false; creatingSmart = false; creatingFolder = false; }
        }}
        onblur={submitNewPlaylist}
      />
    {:else}
      <button class="new-btn" onclick={() => (creating = true)}>＋ New playlist</button>
      {#if onCreateSmartPlaylist}
        <button class="new-btn" onclick={() => { creatingSmart = true; creating = true; }}>＋ New smart playlist</button>
      {/if}
      {#if onCreateFolder}
        <button class="new-btn" onclick={() => { creatingFolder = true; creating = true; }}>＋ New folder</button>
      {/if}
    {/if}
  </div>

  <!-- Gigs get their own section. Gig-ness is derived (a crate, a second
       section or a set length), so a playlist that gains one moves here. -->
  <div class="section">
    <div class="label" role="listitem" ondragover={(e) => { if (isMoveDrag(e)) e.preventDefault(); }} ondrop={(e) => onMoveDrop(e, null)}>Gigs</div>
    {#each buildTree(folders, gigs.map((p) => ({ ...p, folderId: p.folderId ?? null })), false) as node (node.kind === 'folder' ? node.folder.id : node.playlist.id)}
      {@render treeNode(node, 0)}
    {/each}
    {#if creatingGig}
      <!-- Blur only submits when focus leaves the whole form, so tabbing from
           name to length doesn't create a half-filled gig. -->
      <div
        class="new-gig"
        role="group"
        onfocusout={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) submitGig(); }}
      >
        <!-- svelte-ignore a11y_autofocus -->
        <input class="new-playlist" bind:value={gigName} placeholder="Gig name…" autofocus onkeydown={gigKey} />
        <input
          class="new-playlist"
          bind:value={gigLength}
          placeholder="Length — 3:00"
          aria-invalid={gigLengthInvalid}
          oninput={() => (gigLengthInvalid = false)}
          onkeydown={gigKey}
        />
      </div>
    {:else}
      <button class="new-btn new-gig-btn" onclick={() => (creatingGig = true)}>＋ New gig</button>
    {/if}
  </div>

  {#if sticks.available && (sticks.sticks.length || sticks.volumes.length)}
    <div class="section">
      <div class="label">Sticks</div>
      {#each sticks.sticks as s (s.id)}
        <button class="item stick" class:active={isActive('stick', s.id)} onclick={() => onSelect?.({ section: 'stick', item: s.id })}>
          <span class="plug" class:on={!!s.mounted} title={s.mounted ? 'Plugged in' : 'Not plugged in'}></span>
          <span class="stick-name">{s.name}</span>
          <span class="stick-status" class:due={!!s.mounted && (s.behind > 0 || !s.lastSyncedAt) && !isRunning(s.job)}>{stickStatus(s)}</span>
        </button>
      {/each}
      {#each sticks.volumes as v (v.uuid)}
        <button class="item stick" class:active={isActive('stick', `v-${v.uuid}`)} onclick={() => onSelect?.({ section: 'stick', item: `v-${v.uuid}` })}>
          <span class="plug on"></span>
          <span class="stick-name">{v.name}</span>
          <span class="stick-status due">Set up</span>
        </button>
      {/each}
    </div>
  {/if}

  <div class="section">
    <div class="label">Sources</div>
    {#each sources as src}
      <button
        class="item"
        class:active={isActive('sources', src.id)}
        title={src.lastSyncedAt ? relativeTime(src.lastSyncedAt) : ''}
        onclick={() => onSelect?.({ section: 'sources', item: src.id })}
      >
        <span class="dot {src.id}" class:dim={src.isStub}></span>
        <span>{src.name}</span>
        <span class="count">{src.isStub ? '—' : src.count.toLocaleString()}</span>
      </button>
    {/each}
  </div>

  <div class="section">
    <div class="label">Add</div>
    {#each writableSources as src}
      <button
        class="item"
        class:active={isActive('add', src.id)}
        onclick={() => onSelect?.({ section: 'add', item: src.id })}
      >
        <span class="dot {src.id}"></span>
        <span>{src.name}</span>
      </button>
    {/each}
  </div>
</aside>

<style>
  .stick { gap: 8px; }
  .plug { width: 7px; height: 7px; border-radius: 50%; border: 1px solid var(--text-subtle); flex: none; }
  .plug.on { background: var(--success, #3fb950); border-color: transparent; }
  .stick-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .stick-status { font-size: 11px; color: var(--text-subtle); white-space: nowrap; }
  .stick-status.due { color: var(--accent); }
  .smart { color: var(--accent); margin-right: 5px; font-size: 10px; }
  .tree-row { display: block; }
  .folder-row { display: flex; align-items: center; }
  .folder-row .item { flex: 1; min-width: 0; }
  .tri { color: var(--text-subtle); font-size: 10px; width: 10px; }
  .folder-more { background: none; border: 0; color: var(--text-subtle); cursor: pointer; padding: 0 12px 0 4px; font-size: 13px; opacity: 0; }
  .folder-row:hover .folder-more, .folder-more:focus-visible { opacity: 1; }
  .folder-menu { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12px; color: var(--text-muted); padding: 2px 16px 6px; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .rail {
    border-right: 1px solid var(--border);
    padding: 14px 0;
    overflow-y: auto;
    background: var(--bg);
    height: 100%;
  }
  .section { margin-bottom: 18px; }
  .label {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-subtle);
    padding: 0 16px 6px;
    font-weight: 600;
  }
  .item {
    background: transparent;
    border: 0;
    padding: 5px 16px;
    color: var(--text);
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 9px;
    font-family: inherit;
    font-size: 13px;
    width: 100%;
    text-align: left;
    border-left: 2px solid transparent;
  }
  .item:hover { background: var(--bg-row-hover); }
  .item.active {
    background: var(--accent-bg);
    border-left-color: var(--accent);
  }
  .item .count {
    color: var(--text-subtle);
    font-size: 11px;
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }
  .dot {
    width: 6px; height: 6px; border-radius: 50%;
    flex-shrink: 0;
  }
  .dot.discogs   { background: var(--src-discogs); }
  .dot.local    { background: var(--src-local); }
  .dot.dim { opacity: 0.35; }
  .item .count.attention { color: var(--accent); }
  .item .flag { color: var(--warn, #d69a2c); font-weight: 700; font-size: 12px; }
  .item .flag.alone { margin-left: auto; }

  .item.drop-target {
    background: var(--accent-bg);
    border-left-color: var(--accent);
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .item.drop-target .pname { color: var(--accent); }
  .pname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .new-playlist[aria-invalid='true'] { border-color: var(--danger); }
  .new-btn {
    background: transparent;
    border: 0;
    padding: 5px 16px;
    color: var(--text-subtle);
    cursor: pointer;
    font-family: inherit;
    font-size: 12px;
    width: 100%;
    text-align: left;
  }
  .new-btn:hover { color: var(--text); background: var(--bg-row-hover); }
  .new-playlist {
    margin: 2px 12px;
    width: calc(100% - 24px);
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 3px;
    padding: 4px 6px;
    color: var(--text);
    font-family: inherit;
    font-size: 12px;
  }
</style>
