<script lang="ts">
  /**
   * A stick's page: what's ticked for it, what the next sync will do, and the
   * sync itself (progress, summary, Eject). For a drive that isn't a stick yet,
   * the set-up form instead. Laptop only.
   */
  import { untrack } from 'svelte';
  import type { NavValue } from '$lib/stores/explorerState.svelte';
  import { buildTree, type PlaylistFolder, type TreeNode } from '$lib/playlistTree';
  import { sticks, isRunning, type FoundOnStick, type FromPlayers, type StickJob, type StickVolume } from '$lib/stores/sticks.svelte';
  import { player } from '$lib/stores/player.svelte';
  import { deck } from '$lib/stores/deck.svelte';
  import type { PlaylistTrack } from '$lib/stores/playlists.svelte';
  import type { Prep } from '$lib/deck/prep';
  import { livePrep } from '$lib/deck/livePrep.svelte';
  import PrepMarker from './PrepMarker.svelte';
  import StickChoose from './StickChoose.svelte';

  let { item, onNavigate }: { item: string; onNavigate: (nav: NavValue) => void } = $props();

  interface LibPlaylist { id: string; name: string; folderId: string | null; isSmart: boolean }
  interface Preview {
    add: number; remove: number; recopy: number; reanalyse: number; rekey: number; conversions: number;
    bytesToCopy: number; bytesFreed: number; skipped: { label: string; reason: string }[]; empty: string[]; tracks: number;
    freeBytes: number; totalBytes: number; boothBytes: number;
    needsTakeover: false | 'rekordbox-export' | 'rekordbox-changed'; rekordboxRunning: boolean; tooBig: string[]; unanalysed: number; analysisActive: boolean;
    rekordboxLeftovers: { tracks: number; bytes: number } | null;
  }
  interface Page {
    stick: { id: string; name: string; selection: { folderIds: string[]; playlistIds: string[] }; lastSyncedAt: string | null; found: FoundOnStick | null; clearFolders: boolean };
    mounted: StickVolume | null;
    library: { folders: PlaylistFolder[]; playlists: LibPlaylist[] };
    preview: Preview | null;
    behind: number;
    job: StickJob | null;
    /** What the selection puts on the stick that isn't gig-ready yet. */
    prep: { total: number; needs: number; tracks: (PlaylistTrack & { prep: Prep | null })[] };
  }

  // rekordbox's own Sync Manager can rewrite a stick when rekordbox opens (BOO-146; BOO-210 checks it on hardware).
  const REKORDBOX_SYNC_NOTE = 'If rekordbox syncs this stick automatically, turn that off in rekordbox’s Sync Manager, or it will overwrite Booth’s work the next time you open rekordbox.';
  const TAKEOVER = 'This stick has a rekordbox export. Booth will replace its playlists on the player. Your other files stay. Don’t open this stick in rekordbox afterwards; it will rewrite it.';

  const COULD_CLEAR = 'Clearing out the old folders could make room.';

  const volumeUuid = $derived(item.startsWith('v-') ? item.slice(2) : null);
  const volume = $derived(volumeUuid ? sticks.volumes.find((v) => v.uuid === volumeUuid) ?? null : null);

  let page = $state<Page | null>(null);
  let missing = $state(false);
  let busy = $state(false);
  let editingName = $state(false);
  let nameDraft = $state('');
  let confirming = $state(false);
  let confirmingForget = $state(false);
  let clearRekordbox = $state(false);
  let ejectNote = $state<string | null>(null);
  let ejecting = $state(false);
  let setupName = $state('');
  let setupError = $state('');

  /** Brought-back tracks, each opening in the deck. */
  function openInDeck(t: { trackId: string; label: string }, all: { trackId: string; label: string }[]) {
    const [artist, ...rest] = t.label.split(' — ');
    player.playFrom({ kind: 'playlist', playlistId: `stick:${page!.stick.id}`, ids: all.map((x) => x.trackId) }, t.trackId, { trackId: t.trackId, title: rest.join(' — ') || t.label, artist: rest.length ? artist : '' });
    if (!deck.open) deck.toggle();
  }
  const anyFromPlayers = (f: FromPlayers | undefined): f is FromPlayers => !!f && Object.values(f).some((v) => v.length > 0);
  const heldBy = (f: FromPlayers, reason: FromPlayers['held'][number]['reason']) => f.held.filter((h) => h.reason === reason);

  async function load(id: string) {
    const r = await fetch(`/api/sticks/${id}`);
    if (r.status === 404) {
      missing = true;
      page = null;
      return;
    }
    missing = false;
    if (r.ok && item === id) page = await r.json();
  }

  $effect(() => {
    const id = item;
    ejectNote = null;
    confirming = false;
    confirmingForget = false;
    if (id.startsWith('v-')) {
      page = null;
      return;
    }
    void load(id);
    // Self-scheduling; the page is read untracked so a load doesn't re-run the effect (and reset the takeover question).
    // While a sync runs, poll only the job, fast, so progress moves smoothly; reload the whole page once it ends.
    // Idle, reload the page every 5 s. The 250 ms tick also picks up a sync started from this page straight away.
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let lastLoad = Date.now();
    const tick = () => {
      if (stopped) return;
      timer = setTimeout(async () => {
        const running = untrack(() => isRunning(page?.job ?? null));
        if (running) {
          const r = await fetch(`/api/sticks/${id}/sync`).catch(() => null);
          const job = r?.ok ? ((await r.json()) as { job: StickJob | null }).job : null;
          if (page && item === id && isRunning(job)) page.job = job;
          else {
            await load(id);
            lastLoad = Date.now();
          }
        } else if (Date.now() - lastLoad >= 5000) {
          await load(id);
          lastLoad = Date.now();
        }
        tick();
      }, 250);
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });

  $effect(() => {
    if (volume && !setupName) setupName = volume.name;
  });

  // What a new drive already holds. Reading it walks the whole drive, so it's asked once per drive:
  // keyed on the id, which stays the same string while the sidebar's poll replaces the volume every 5 s.
  let found = $state<FoundOnStick | null>(null);
  const pluggedIn = $derived(volume?.uuid ?? null);
  $effect(() => {
    const uuid = pluggedIn;
    found = null;
    if (!uuid) return;
    let stale = false;
    void fetch(`/api/sticks/volumes/${encodeURIComponent(uuid)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ found: FoundOnStick | null }>) : null))
      .then((b) => {
        if (!stale) found = b?.found ?? null;
      })
      .catch(() => {}); // Nothing to say about it: the page reads as it does for an empty drive.
    return () => {
      stale = true;
    };
  });
  const matchText = (total: number, matched: number) =>
    total === 1 ? (matched ? 'It matches a playlist in Booth.' : 'It doesn’t match a playlist in Booth.')
    : matched === 0 ? 'None match playlists in Booth.'
    : matched === 1 ? '1 matches a playlist in Booth.'
    : `${matched} match playlists in Booth.`;

  async function patch(body: object) {
    if (!page) return;
    const r = await fetch(`/api/sticks/${page.stick.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) page = await r.json();
    void sticks.load();
  }

  // Ticking. A ticked folder covers everything under it.
  const ticked = $derived(new Set([...(page?.stick.selection.folderIds ?? []), ...(page?.stick.selection.playlistIds ?? [])]));
  const parentOf = $derived(new Map((page?.library.folders ?? []).map((f) => [f.id, f.parentId])));
  function coveredBy(folderId: string | null): boolean {
    for (let f = folderId; f; f = parentOf.get(f) ?? null) if (ticked.has(f)) return true;
    return false;
  }
  function toggle(kind: 'folder' | 'playlist', id: string) {
    if (!page) return;
    const sel = { folderIds: [...page.stick.selection.folderIds], playlistIds: [...page.stick.selection.playlistIds] };
    const list = kind === 'folder' ? sel.folderIds : sel.playlistIds;
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    else list.push(id);
    void patch({ selection: sel });
  }
  // Old playlist folders the first sync can clear: those matching a playlist ticked now, itself or through a folder.
  const oldFolders = $derived.by(() => {
    if (!page || page.stick.lastSyncedAt) return [];
    const folderOf = new Map(page.library.playlists.map((l) => [l.id, l.folderId]));
    return (page.stick.found?.folders ?? []).filter((f) => f.playlistId && folderOf.has(f.playlistId) && (ticked.has(f.playlistId) || coveredBy(folderOf.get(f.playlistId)!)));
  });
  const unmatched = $derived((page?.stick.found?.folders ?? []).filter((f) => !f.playlistId));
  const clearing = $derived(oldFolders.length > 0 && !!page?.stick.clearFolders);
  async function setClearing(on: boolean) {
    busy = true; // Sync waits for the choice to be saved.
    try {
      await patch({ clearFolders: on });
    } finally {
      busy = false;
    }
  }

  const tree = $derived(page ? buildTree(page.library.folders, page.library.playlists, false) : []);

  async function sync(confirmTakeover = false) {
    if (!page) return;
    if (page.preview?.needsTakeover && !confirmTakeover) {
      confirming = true;
      clearRekordbox = false;
      return;
    }
    confirming = false;
    busy = true;
    try {
      await fetch(`/api/sticks/${page.stick.id}/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmTakeover, clearRekordbox: confirmTakeover && clearRekordbox }) });
      await load(page.stick.id);
      void sticks.load();
    } finally {
      busy = false;
    }
  }

  async function cancel() {
    if (page) await fetch(`/api/sticks/${page.stick.id}/sync`, { method: 'DELETE' });
  }

  async function eject() {
    if (!page) return;
    busy = true;
    ejecting = true;
    try {
      const r = await (await fetch(`/api/sticks/${page.stick.id}/eject`, { method: 'POST' })).json();
      ejectNote = r.ok ? 'Ejected. Safe to unplug.' : `Couldn’t eject: ${r.reason ?? 'the stick is in use'}.`;
      void sticks.load();
    } finally {
      busy = false;
      ejecting = false;
    }
  }

  async function forget() {
    if (!page) return;
    await fetch(`/api/sticks/${page.stick.id}`, { method: 'DELETE' });
    await sticks.load();
    onNavigate({ section: 'library', item: 'all' });
  }

  async function setUp() {
    if (!volume) return;
    busy = true;
    try {
      const r = await fetch('/api/sticks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uuid: volume.uuid, name: setupName.trim() || volume.name }) });
      if (r.ok) {
        setupError = '';
        const { id } = await r.json();
        await sticks.load();
        onNavigate({ section: 'stick', item: id });
      } else {
        setupError = ((await r.json().catch(() => null)) as { message?: string } | null)?.message ?? "Booth couldn't set up this drive.";
      }
    } finally {
      busy = false;
    }
  }

  async function notAStick() {
    if (!volume) return;
    await fetch(`/api/sticks/volumes/${encodeURIComponent(volume.uuid)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ignore: true }) });
    await sticks.load();
    onNavigate({ section: 'library', item: 'all' });
  }

  const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.round(b / 1e6))} MB`);
  const n = (x: number, one: string, many = `${one}s`) => `${x.toLocaleString()} ${x === 1 ? one : many}`;
  const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const LIST = 8;
  const some = (names: string[]) => names.length > LIST + 1 ? `${names.slice(0, LIST).join(', ')} and ${(names.length - LIST).toLocaleString()} more` : names.join(', ');
  const plural = (x: number, word: string) => `${x} ${word}${x === 1 ? '' : 's'}`;

  function phaseText(j: Extract<StickJob, { state: 'syncing' }>): string {
    const p = j.progress;
    const at = `${p.done + (p.done < p.total ? 1 : 0)} of ${p.total}`;
    if (p.phase === 'reusing') return p.current ? `Moving songs into place, ${at} · ${p.current}` : `Checking songs already on the stick${p.total ? `, ${at}` : ''}`;
    if (p.phase === 'copying') return `Copying ${at}${p.current ? ` · ${p.current}` : ''}`;
    if (p.phase === 'analysis') return `Writing analysis ${at}${p.current ? ` · ${p.current}` : ''}`;
    if (p.phase === 'artwork') return `Adding artwork ${at}`;
    if (p.phase === 'database') return 'Writing the playlists';
    if (p.phase === 'cleaning') return 'Tidying up';
    return 'Checking the stick';
  }

  function problemText(j: Extract<StickJob, { state: 'problem' }>): string {
    const p = j.problem;
    switch (p.kind) {
      case 'rekordbox-running': return 'rekordbox is open. Quit it, then sync again: rekordbox rewrites any stick it has open.';
      case 'no-space': return `Not enough space: the sync needs ${gb(p.needed ?? 0)} and the stick has ${gb(p.free ?? 0)} free.${p.canClearFolders ? ` ${COULD_CLEAR}` : ''}`;
      case 'too-big': return `Some files are over the 4 GB this stick’s format allows: ${(p.files ?? []).join(', ')}.`;
      case 'not-writable': return 'Booth can’t write to this stick. Is it locked?';
      case 'unplugged': return 'The stick was unplugged before the sync finished. The player still has the previous set; sync again to finish.';
      case 'cancelled': return 'Sync stopped. The stick still has the previous set.';
      case 'takeover-needed': return 'The stick changed since Booth last synced it.';
      default: return `The sync didn’t finish: ${p.message ?? 'something went wrong'}.`;
    }
  }
</script>

{#snippet node(n: TreeNode<LibPlaylist>, depth: number)}
  {#if n.kind === 'folder'}
    {@const covered = coveredBy(n.folder.parentId)}
    <label class="row" style:padding-left="{12 + depth * 18}px">
      <input type="checkbox" checked={covered || ticked.has(n.folder.id)} disabled={covered} onchange={() => toggle('folder', n.folder.id)} />
      <span class="folder">▾ {n.folder.name}</span>
      {#if ticked.has(n.folder.id)}<span class="hint">everything in it, now and later</span>{/if}
    </label>
    {#each n.children as c (c.kind === 'folder' ? c.folder.id : c.playlist.id)}
      {@render node(c, depth + 1)}
    {/each}
  {:else}
    {@const covered = coveredBy(n.playlist.folderId)}
    <label class="row" style:padding-left="{12 + depth * 18}px">
      <input type="checkbox" checked={covered || ticked.has(n.playlist.id)} disabled={covered} onchange={() => toggle('playlist', n.playlist.id)} />
      <span>{#if n.playlist.isSmart}<span class="smart">✦</span>{/if}{n.playlist.name}</span>
    </label>
  {/if}
{/snippet}

<div class="stick-view">
  {#if volumeUuid}
    {#if volume}
      <header>
        <h2>New drive: {volume.name}</h2>
        <p class="muted">{gb(volume.freeBytes)} free of {gb(volume.totalBytes)}</p>
      </header>
      {#if found && (found.folders.length || found.rekordbox)}
        {#if found.folders.length}
          <p>Already on this stick: {n(found.folders.length, 'playlist folder')}. {matchText(found.folders.length, found.folders.filter((f) => f.playlistId).length)}</p>
        {/if}
        {#if found.rekordbox}
          <p>Already on this stick: a rekordbox export{#if found.rekordbox.playlists}{' '}with {n(found.rekordbox.playlists, 'playlist')}. {matchText(found.rekordbox.playlists, found.rekordbox.matched)}{:else}.{/if}</p>
        {/if}
        <p>Set it up and Booth will rewrite the stick to hold the playlists you tick. {#if found.playlistIds.length === 1}The one that matches starts ticked.{' '}{:else if found.playlistIds.length}The {found.playlistIds.length.toLocaleString()} that match start ticked.{' '}{/if}Nothing changes until you sync.</p>
      {:else}
        <p>Set this drive up as a stick and Booth will keep the playlists you choose on it, with Booth’s analysis, ready for the player.</p>
      {/if}
      {#if volume.hasRekordboxExport}<p class="warn">{TAKEOVER}</p>{/if}
      <form class="setup" onsubmit={(e) => { e.preventDefault(); void setUp(); }}>
        <label class="visually-hidden" for="stick-name">Stick name</label>
        <input id="stick-name" bind:value={setupName} placeholder="Stick name" disabled={busy} />
        <button class="button primary" type="submit" disabled={busy}>Set up</button>
        <button class="button link" type="button" onclick={notAStick}>Not a DJ stick</button>
      </form>
      {#if setupError}<p class="warn" role="alert">{setupError}</p>{/if}
    {:else}
      <p class="muted">That drive isn’t plugged in any more.</p>
    {/if}
  {:else if missing}
    <p class="muted">Booth doesn’t know that stick any more.</p>
  {:else if page}
    {@const p = page.preview}
    {@const job = page.job}
    <header>
      {#if editingName}
        <!-- svelte-ignore a11y_autofocus -->
        <input class="name-input" bind:value={nameDraft} autofocus
          onkeydown={(e) => { if (e.key === 'Enter') { editingName = false; void patch({ name: nameDraft }); } else if (e.key === 'Escape') editingName = false; }}
          onblur={() => { editingName = false; if (nameDraft.trim() && nameDraft !== page?.stick.name) void patch({ name: nameDraft }); }} />
      {:else}
        <h2><button class="name" title="Rename" onclick={() => { nameDraft = page?.stick.name ?? ''; editingName = true; }}>{page.stick.name}</button></h2>
      {/if}
      <p class="muted">
        {#if page.mounted}Plugged in{:else}Not plugged in{/if}
        {#if page.stick.lastSyncedAt} · last synced {new Date(page.stick.lastSyncedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{/if}
        {#if !page.mounted && page.stick.lastSyncedAt} · {page.behind > 0 ? `${plural(page.behind, 'playlist')} behind` : 'up to date'}{/if}
      </p>
      {#if page.mounted?.recordLost}
        <p class="hint">Booth’s notes on this stick were deleted. The next sync writes everything again.</p>
      {/if}
    </header>

    {#if page.mounted && p && p.totalBytes > 0}
      {@const other = Math.max(0, p.totalBytes - p.freeBytes - p.boothBytes)}
      {@const after = p.freeBytes - p.bytesToCopy + p.bytesFreed}
      <div class="space" role="img" aria-label="{gb(p.boothBytes)} of Booth’s files, {gb(other)} other, {gb(p.freeBytes)} free">
        <span class="booth" style:width="{(p.boothBytes / p.totalBytes) * 100}%"></span>
        <span class="other" style:width="{(other / p.totalBytes) * 100}%"></span>
      </div>
      <p class="legend"><span class="sw booth"></span>Booth {gb(p.boothBytes)} <span class="sw other"></span>Other {gb(other)} <span class="sw free"></span>Free {gb(p.freeBytes)}{#if (p.bytesToCopy || p.bytesFreed) && !clearing} · {gb(Math.max(0, after))} free after the sync{/if}</p>
    {/if}

    <section class="sync">
      {#if job?.state === 'choosing'}
        <StickChoose stickId={page.stick.id} rows={job.rows} onOpen={(t) => openInDeck(t, job.rows)} />
      {:else if job && isRunning(job)}
        {#if job.state === 'analysing'}
          <p>Analysing {plural(job.waiting, 'track')} first…</p>
        {:else if job.state === 'syncing'}
          <p>{phaseText(job)}</p>
          {#if job.progress.bytesTotal}<progress max={job.progress.bytesTotal} value={job.progress.bytesDone ?? 0}></progress>
          {:else if job.progress.total}<progress max={job.progress.total} value={job.progress.done}></progress>{/if}
        {/if}
        <p class="warn">Don’t unplug.</p>
        <button class="button link" onclick={cancel}>Stop</button>
      {:else}
        {#if job?.state === 'done' && !ejectNote}
          {@const r = job.result}
          <p class="ok">Synced: {n(r.copied, 'track')} copied{#if r.reused}, {r.reused.toLocaleString()} already on the stick{/if}{#if r.removed}, {r.removed} removed{/if}{#if r.reanalysed}, {r.reanalysed} with new analysis{/if}{#if r.conversions}, {r.conversions} converted{/if}{#if r.rekordboxRemoved}, {plural(r.rekordboxRemoved, 'old rekordbox track')} removed{/if}.{#if r.failed.length} {plural(r.failed.length, 'track')} couldn’t go: {r.failed.map((f) => f.label).join(', ')}.{/if}</p>
          {#if r.leftInOldFolders?.length}
            {@const left = r.leftInOldFolders}
            <details>
              <summary>{n(left.length, 'song')} in the old folders {left.length === 1 ? 'isn’t' : 'aren’t'} in your library or couldn’t be read, so Booth left {left.length === 1 ? 'it' : 'them'}</summary>
              <ul>{#each left as path (path)}<li>{path}</li>{/each}</ul>
            </details>
          {/if}
          {#if anyFromPlayers(r.fromPlayers)}
            {@const f = r.fromPlayers}
            {@const back = [...f.cues, ...f.grids.filter((g) => !f.cues.some((c) => c.trackId === g.trackId))]}
            {#if back.length}
              <p class="from-players">From the players: cues on {n(f.cues.length, 'track')}, grid on {f.grids.length}.
                {#each back as t, i (t.trackId)}{#if i}, {/if}<button type="button" class="button link" onclick={() => openInDeck(t, back)}>{t.label}</button>{/each}
              </p>
            {/if}
            {#if heldBy(f, 'both').length}<p class="muted">Changed on the player and in Booth since the last sync: {n(heldBy(f, 'both').length, 'track')}, left as they are on the stick for now.</p>{/if}
            {#if heldBy(f, 'unknown').length}<p class="muted">Booth can’t tell which side changed: {n(heldBy(f, 'unknown').length, 'track')}, left as they are.</p>{/if}
            {@const unreadYet = [...heldBy(f, 'unknown-sections'), ...heldBy(f, 'lists-changed')]}
            {#if unreadYet.length}<p class="muted">A player saved something Booth can’t read yet on {n(unreadYet.length, 'track')}, left as they are: {unreadYet.map((h) => h.label).join(', ')}.</p>{/if}
            {#if heldBy(f, 'variable-nudge').length}<p class="muted">Grid nudged on a variable-tempo grid: {n(heldBy(f, 'variable-nudge').length, 'track')}, left as they are on the stick for now.</p>{/if}
            {#if f.notPinned.length}<p class="muted">Grid not pinned (variable tempo): {n(f.notPinned.length, 'track')}.</p>{/if}
            {#if f.unreadable.length}<p class="muted">Couldn’t read from the stick: {n(f.unreadable.length, 'track')} ({f.unreadable.map((u) => u.label).join(', ')}).</p>{/if}
          {/if}
        {:else if job?.state === 'problem' && job.problem.kind !== 'takeover-needed'}
          <p class="problem">{problemText(job)}</p>
        {/if}
        {#if ejectNote}<p class="ok">{ejectNote}</p>{/if}

        {#if !page.mounted}
          <p class="muted">Plug the stick in to sync it.</p>
        {:else if p}
          {#if p.add || p.remove || p.recopy || p.reanalyse || p.rekey}
            <p>Next sync: {[p.add && `add ${n(p.add, 'track')}`, p.remove && `remove ${p.remove}`, p.recopy && `copy ${p.recopy} again`, p.reanalyse && `update analysis for ${p.reanalyse}`, p.rekey && `update the key for ${p.rekey}`].filter(Boolean).join(', ')}{#if p.conversions} ({p.conversions} converted for the player){/if}.</p>
          {:else if p.tracks}
            <p class="muted">Up to date: {n(p.tracks, 'track')} on the stick.</p>
          {:else if !p.empty.length}
            <p class="muted">Tick playlists below to put them on this stick.</p>
          {/if}
          {#if p.empty.length}
            <p class="muted">Empty right now, so on the stick with nothing in it until the next sync after it fills: {p.empty.join(', ')}.</p>
          {/if}
          {#if p.unanalysed && p.analysisActive}<p class="muted">{plural(p.unanalysed, 'track')} still being analysed; the next sync waits for them.</p>
          {:else if p.unanalysed}<p class="muted">{plural(p.unanalysed, 'track')} have no analysis yet and analysis is off; they go on without it, and the player analyses them itself.</p>{/if}
          {#if p.skipped.length}
            <details><summary>{plural(p.skipped.length, 'track')} can’t go on the stick</summary>
              <ul>{#each p.skipped as s, i (i)}<li>{s.label} <span class="muted">— {s.reason === 'no file' ? 'no file to copy (a record only)' : 'file missing'}</span></li>{/each}</ul>
            </details>
          {/if}
          {#if p.rekordboxRunning}
            <p class="problem">rekordbox is open. Quit it to sync: rekordbox rewrites any stick it has open.</p>
          {:else if p.tooBig.length}
            <p class="problem">Too big for this stick’s format (4 GB a file): {p.tooBig.join(', ')}.</p>
          {:else if p.bytesToCopy > p.freeBytes && !clearing}
            <p class="problem">Not enough space: the sync needs {gb(p.bytesToCopy)} and the stick has {gb(p.freeBytes)} free.{#if oldFolders.length}{' '}{COULD_CLEAR}{/if}</p>
          {/if}
          {#if oldFolders.length}
            <label class="clear">
              <input type="checkbox" checked={page.stick.clearFolders} disabled={busy} onchange={(e) => setClearing(e.currentTarget.checked)} />
              <span>Clear out the old {oldFolders.length === 1 ? 'folder for this playlist' : 'folders for these playlists'} ({n(oldFolders.length, 'folder')})
                <span class="hint">Songs that are in your Booth library move into place, so they don’t need copying again. Anything else in {oldFolders.length === 1 ? 'that folder' : 'those folders'} stays.</span></span>
            </label>
            {#if unmatched.length}
              <p class="hint">{WORDS[unmatched.length] ?? unmatched.length.toLocaleString()} {unmatched.length === 1 ? 'folder matches nothing in Booth and stays as it is' : 'folders match nothing in Booth and stay as they are'}: {some(unmatched.map((f) => f.path))}</p>
            {/if}
          {/if}
          <!-- With the old folders being cleared, Booth can't say yet what will fit: the sync checks before it touches anything. -->
          <div class="actions">
            <button class="button primary" disabled={busy || p.rekordboxRunning || p.tooBig.length > 0 || (p.bytesToCopy > p.freeBytes && !clearing) || (!p.add && !p.remove && !p.recopy && !p.reanalyse && !p.rekey && page.behind === 0)} onclick={() => sync()}>Sync</button>
            <button class="button secondary" disabled={busy} onclick={eject}>{ejecting ? 'Ejecting…' : 'Eject'}</button>
          </div>
          <p class="hint">{REKORDBOX_SYNC_NOTE}</p>
        {/if}
      {/if}
    </section>

    {#if page.prep.needs}
      {@const prepIds = page.prep.tracks.filter((x) => x.canPlay).map((x) => x.id)}
      <section class="needs-prep">
        <h3>Needs prep ({page.prep.needs})</h3>
        <!-- `body` scopes ↑/↓ row navigation; the open deck follows focus on rows with data-track-id. -->
        <div class="body">
          {#each page.prep.tracks as t (t.id)}
            <button type="button" class="row-btn" data-id={t.id} data-track-id={t.canPlay ? t.id : undefined}
              ondblclick={() => { if (t.canPlay) player.playFrom({ kind: 'playlist', playlistId: `stick:${page!.stick.id}`, ids: prepIds }, t.id, { trackId: t.id, title: t.title, artist: t.artist, thumbUrl: t.thumb_url, releaseId: t.release_id, bpm: t.bpm ?? null }); }}>
              <span class="title">{t.title}</span><span class="artist">{t.artist}</span><PrepMarker prep={livePrep(t)} />
            </button>
          {/each}
        </div>
      </section>
    {:else if page.prep.total}
      <p class="muted">Every track on this stick is ready.</p>
    {/if}

    {#if confirming}
      <div class="confirm" role="alertdialog" aria-labelledby="takeover-title">
        <p id="takeover-title"><strong>{p?.needsTakeover === 'rekordbox-changed' ? 'Something else rewrote this stick since Booth synced it.' : 'This stick has a rekordbox export.'}</strong></p>
        <p>{TAKEOVER}</p>
        <p>{REKORDBOX_SYNC_NOTE}</p>
        {#if p?.rekordboxLeftovers?.tracks}
          <label class="clear">
            <input type="checkbox" bind:checked={clearRekordbox} />
            <span>Also remove rekordbox’s old music and analysis from this stick ({p.rekordboxLeftovers.tracks} {p.rekordboxLeftovers.tracks === 1 ? 'track' : 'tracks'}, {gb(p.rekordboxLeftovers.bytes)}).
              <span class="hint">Only what rekordbox exported. Booth’s tracks and your other files stay.</span></span>
          </label>
        {/if}
        <div class="actions">
          <button class="button primary" onclick={() => sync(true)}>Replace and sync</button>
          <button class="button secondary" onclick={() => (confirming = false)}>Cancel</button>
        </div>
      </div>
    {/if}

    <section class="choose">
      <h3>On this stick</h3>
      {#if tree.length}
        {#each tree as t (t.kind === 'folder' ? t.folder.id : t.playlist.id)}{@render node(t, 0)}{/each}
      {:else}
        <p class="muted">No playlists yet.</p>
      {/if}
    </section>

    {#if confirmingForget}
      <div class="confirm" role="alertdialog" aria-labelledby="forget-title">
        <p id="forget-title"><strong>Forget {page.stick.name}?</strong></p>
        <p>Booth stops keeping track of this stick: it takes it off the list, and forgets which playlists were ticked for it and when it was last synced.</p>
        <p>Nothing on the stick changes. Its music and playlists stay on it, and the player can still read them.</p>
        <p>If you plug it in again, Booth offers it as a new drive, and you’ll tick its playlists again.</p>
        <div class="actions">
          <button class="button primary" onclick={forget}>Forget this stick</button>
          <button class="button secondary" onclick={() => (confirmingForget = false)}>Cancel</button>
        </div>
      </div>
    {:else}
      <p class="forget"><button class="button link" onclick={() => (confirmingForget = true)}>Forget this stick…</button> <span class="muted">Booth stops tracking it. Nothing on the stick is touched.</span></p>
    {/if}
  {/if}
</div>

<style>
  .stick-view { padding: 20px 28px 40px; overflow-y: auto; height: 100%; }
  header { margin-bottom: 14px; }
  h2 { margin: 0 0 4px; font-size: 20px; }
  h3 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-subtle); margin: 22px 0 8px; }
  .name { background: none; border: 0; padding: 0; font: inherit; color: var(--text); cursor: text; }
  .name-input { font-size: 20px; font-weight: 600; background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: var(--radius); padding: 2px 6px; }
  p { margin: 0 0 8px; line-height: 1.5; }
  .muted { color: var(--text-subtle); }
  .warn { color: var(--warning, #d29922); }
  .ok { color: var(--success, #3fb950); }
  .from-players .button.link { padding: 0; }
  .problem { color: var(--danger); }
  .space { display: flex; height: 10px; border-radius: 5px; overflow: hidden; background: var(--bg-input); border: 1px solid var(--border); margin: 6px 0 4px; }
  .space .booth, .sw.booth { background: var(--accent); }
  .space .other, .sw.other { background: var(--text-subtle); }
  .sw.free { background: var(--bg-input); border: 1px solid var(--border-strong); }
  .legend { font-size: 12px; color: var(--text-muted); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .sw { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-left: 6px; }
  .sync { margin: 14px 0; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius); }
  progress { width: 100%; margin: 4px 0 8px; }
  .actions { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
  .button { display: inline-flex; align-items: center; height: 28px; padding: 0 14px; border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; cursor: pointer; font: inherit; }
  .button.primary { background: var(--accent); color: var(--bg); }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.link { background: none; padding: 0; color: var(--text-subtle); text-decoration: underline; height: auto; }
  .button:disabled { opacity: 0.45; cursor: default; }
  .button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .clear { display: flex; gap: 8px; align-items: flex-start; margin: 8px 0; cursor: pointer; }
  .clear .hint { display: block; }
  .confirm { border: 1px solid var(--warning, #d29922); border-radius: var(--radius); padding: 12px 14px; margin: 12px 0; }
  .choose .row { display: flex; align-items: center; gap: 8px; padding-top: 3px; padding-bottom: 3px; cursor: pointer; }
  .folder { color: var(--text-muted); }
  .hint { font-size: 11px; color: var(--text-subtle); }
  .smart { color: var(--accent); margin-right: 5px; font-size: 10px; }
  details { font-size: 12px; margin: 4px 0 8px; }
  summary { cursor: pointer; color: var(--text-muted); }
  ul { margin: 4px 0 0; padding-left: 16px; max-height: 160px; overflow-y: auto; }
  .setup { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
  .setup input { height: 28px; padding: 0 10px; background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: var(--radius); }
  .forget { margin-top: 24px; font-size: 12px; }
  .needs-prep .body { display: flex; flex-direction: column; max-height: 320px; overflow-y: auto; border: 1px solid var(--border); border-radius: var(--radius); }
  .needs-prep .row-btn { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) 64px; gap: 10px; align-items: center; padding: 5px 10px; background: none; border: 0; color: inherit; text-align: left; font: inherit; font-size: 13px; }
  .needs-prep .row-btn:hover { background: var(--bg-row-hover); }
  .needs-prep .row-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .needs-prep .title, .needs-prep .artist { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .needs-prep .artist { color: var(--text-muted); }
  .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
</style>
