<script lang="ts">
  /**
   * Importing playlists from Apple Music or rekordbox, in Sources → Local: the
   * app's playlists and folders with checkboxes (plain ones ticked, smart ones
   * and ones imported before unticked), then a one-time import into Booth.
   * The rekordbox panel shows only when rekordbox is connected.
   * `offer` opens the picker by itself, as the last step of connecting (BOO-221).
   * With `onPick` it only asks: connecting iTunes brings the playlists over
   * itself, once the tracks are in (BOO-333). `scope` asks which playlists'
   * tracks come in at all, nothing ticked to start with (BOO-324).
   * rekordbox's lists what was last imported, or the export itself with
   * `fromExport`, while importing it (BOO-341).
   */
  import { onMount } from 'svelte';
  import { importSummary, type ImportSummary } from '$lib/playlistImport';
  import { pickedCover, type PickedPlaylist } from '$lib/rekordboxImport';
  import { hub } from '$lib/stores/hub.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';
  import { playlists } from '$lib/stores/playlists.svelte';
  import { rekordboxImport } from '$lib/stores/rekordboxImport.svelte';

  let {
    source = 'music',
    app = 'iTunes',
    available,
    offer = false,
    onPick,
    scope = false,
    initial,
    onCancel,
    cancelLabel = 'cancel',
    fromExport = false,
  }: {
    source?: 'music' | 'rekordbox';
    app?: string;
    /** Whether the app is connected, when the caller knows; rekordbox asks the server otherwise. */
    available?: boolean;
    /** Just connected: open the picker straight away, worded as the last step. */
    offer?: boolean;
    /** Given the picked playlists instead of importing them; none when there are none, or on Not now. With `scope`, also the folders ticked whole, and the fewest of both that cover the choice, named. */
    onPick?: (ids: string[], folders: string[], chosen: PickedPlaylist[]) => void;
    /** Choosing which playlists' tracks come in, not which playlists to import. */
    scope?: boolean;
    /** Playlists ticked to start with, in place of the usual ones. */
    initial?: string[];
    /** Changing the scope in Settings: leaves it as it was, where connecting offers the whole library. */
    onCancel?: () => void;
    cancelLabel?: string;
    /** rekordbox only: the export's playlists, not those in Booth's copy of the last one imported. */
    fromExport?: boolean;
  } = $props();
  const api = $derived(`/api/playlists/import/${source}`);
  let probed = $state<boolean | null>(null);
  // Opens once per connect; "Not now" or an import ends the offer.
  let offering = $state(false);
  const shown = $derived(offering || (available ?? (source === 'music' || probed === true)));
  onMount(() => {
    if (available === undefined && source !== 'music') fetch(`${api}?probe=1`).then((r) => r.json()).then((b) => (probed = !!b.connected)).catch(() => {});
  });

  let offered = false;
  $effect(() => {
    if (offer && !offered) { offered = true; offering = true; void open(); }
  });
  function close() { items = null; offering = false; if (onCancel) onCancel(); else onPick?.([], [], []); }

  interface Item { sourceId: string; name: string; parentId: string | null; kind: 'folder' | 'plain' | 'smart'; count: number; importedAt: string | null; stillInBooth: boolean }

  let items = $state<Item[] | null>(null);
  let picked = $state<Record<string, boolean>>({});
  let busy = $state(false);
  /** Only some playlists' tracks come in from iTunes, so importing another brings its tracks too. */
  let scoped = $state(false);
  const leave = $derived(onCancel ? cancelLabel : scope ? 'Bring the whole library instead' : null);
  let problem = $state<string | null>(null);
  let summary = $state<ImportSummary | null>(null);

  async function open() {
    problem = null; summary = null; busy = true;
    try {
      const res = await fetch(fromExport ? `${api}?from=export` : api);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { problem = body.message ?? `Booth couldn’t read your ${app} playlists.`; return; }
      if (onPick && !scope && !body.items.length) { onPick([], [], []); return; }
      items = body.items as Item[];
      scoped = !!body.scoped;
      picked = initial ? Object.fromEntries(initial.flatMap((id) => [id, ...playlistsUnder(id).map((p) => p.sourceId)]).map((id) => [id, true])) : scope ? {} : Object.fromEntries(items.filter((i) => i.kind === 'plain' && !i.importedAt).map((i) => [i.sourceId, true]));
    } catch {
      problem = 'Booth didn’t answer. Try again.';
    } finally { busy = false; }
  }

  const childrenOf = (id: string | null) => (items ?? []).filter((i) => i.parentId === id).sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const playlistsUnder = (id: string): Item[] => childrenOf(id).flatMap((c) => (c.kind === 'folder' ? playlistsUnder(c.sourceId) : [c]));
  const folderTicked = (id: string) => { const ps = playlistsUnder(id); return ps.length > 0 && ps.every((p) => picked[p.sourceId]); };
  function tickFolder(id: string, on: boolean) {
    const next = { ...picked };
    for (const p of playlistsUnder(id)) next[p.sourceId] = on;
    picked = next;
  }
  /** Every playlist, smart ones and ones imported before included, or none. */
  function tickAll(on: boolean) {
    picked = on ? Object.fromEntries((items ?? []).filter((i) => i.kind !== 'folder').map((i) => [i.sourceId, true])) : {};
  }
  const playlistIds = $derived(new Set((items ?? []).filter((i) => i.kind !== 'folder').map((i) => i.sourceId)));
  const chosen = $derived(Object.entries(picked).filter(([id, on]) => on && playlistIds.has(id)).map(([id]) => id));
  /** Folders ticked whole: a playlist added to one later comes in too. */
  const chosenFolders = $derived((items ?? []).filter((i) => i.kind === 'folder' && folderTicked(i.sourceId)).map((i) => i.sourceId));
  const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

  async function runImport() {
    if (onPick) { onPick(chosen, scope ? chosenFolders : [], scope ? pickedCover(items ?? [], chosen, chosenFolders) : []); return; }
    busy = true; problem = null;
    try {
      const res = await fetch(api, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pick: chosen }) });
      const body = await res.json().catch(() => ({}));
      // Connected, but never imported since Booth began bringing tracks in: that comes first.
      if (body.problem === 'not_imported') rekordboxImport.open = true;
      if (!res.ok) { problem = body.message ?? 'The import didn’t work, and nothing was added.'; return; }
      summary = body as ImportSummary;
      // Picked while connecting and still waiting: bringing those in as well would make second copies.
      if (source === 'music') void musicLibrary.pickPlaylists([]);
      close();
      await playlists.loadList();
      if (source === 'rekordbox') hub.sourcesChanged(); // their tracks may have come in too
    } finally { busy = false; }
  }
</script>

{#snippet node(it: Item, depth: number)}
  <div class="row" style:padding-left="{depth * 16}px">
    {#if it.kind === 'folder'}
      <label><input type="checkbox" checked={folderTicked(it.sourceId)} onchange={(e) => tickFolder(it.sourceId, (e.currentTarget as HTMLInputElement).checked)} /> <strong>{it.name}</strong></label>
    {:else}
      <label><input type="checkbox" checked={!!picked[it.sourceId]} onchange={(e) => (picked = { ...picked, [it.sourceId]: (e.currentTarget as HTMLInputElement).checked })} /> {it.name}</label>
      <span class="sub">{it.count} track{it.count === 1 ? '' : 's'}</span>
      {#if it.kind === 'smart'}<span class="sub smart"><span class="bang" aria-hidden="true">!</span>smart</span>{/if}
      {#if it.importedAt}<span class="sub">imported on {day(it.importedAt)}{it.stillInBooth ? '' : ', since deleted from Booth'}</span>{/if}
    {/if}
  </div>
  {#if it.kind === 'folder'}
    {#each childrenOf(it.sourceId) as child (child.sourceId)}{@render node(child, depth + 1)}{/each}
  {/if}
{/snippet}

{#if shown}
<section class="import">
  {#if !offer}<div class="line"><span class="label">playlists from {app}</span></div>{/if}
  {#if items && !items.length}
    <p class="muted">{app} has no playlists to bring over.</p>
    <div class="actions"><button class="link" onclick={close}>{leave ?? 'ok'}</button></div>
  {:else if items}
    {#if scope}
      <p><strong>Which playlists?</strong></p>
      <p class="muted">Booth brings in the tracks in the playlists you tick{onCancel && source === 'music' ? '' : ', and the playlists themselves'}. Songs you add to them in {app} later come in {source === 'music' ? 'too' : 'when you import again'}. {app} doesn’t change.</p>
    {:else}
      {#if offering}<p><strong>Bring your playlists too?</strong></p>{/if}
      <p class="muted">Pick what to bring. Each is copied over to Booth. {app} doesn’t change.{#if offering}{' '}You can import more later in Settings.{/if}</p>
      {#if source === 'music'}<p class="muted">{scoped ? 'Any of their tracks that aren’t in Booth yet come in too.' : 'Your tracks are already coming in. This only adds the playlists.'}</p>{:else if !onPick}<p class="muted">Tracks that aren’t in Booth yet come in too.</p>{/if}
    {/if}
    <div class="list">
      <div class="actions all">
        <button class="link" disabled={busy} onclick={() => tickAll(true)}>Select all</button>
        <button class="link" disabled={busy} onclick={() => tickAll(false)}>Deselect all</button>
        <span class="sub picked">{chosen.length} of {playlistIds.size} picked</span>
      </div>
      <div class="tree">
        {#each childrenOf(null) as it (it.sourceId)}{@render node(it, 0)}{/each}
      </div>
      {#if items.some((i) => i.kind === 'smart')}
        <p class="key"><span class="bang" aria-hidden="true">!</span><span><strong>Smart playlists</strong> come in as regular playlists, with the tracks they have today. They won’t update themselves in Booth. Booth has its own smart playlist functionality you can try out.</span></p>
      {/if}
    </div>
    <div class="actions">
      <button disabled={busy || !chosen.length} onclick={runImport}>{busy ? 'Importing…' : `${scope ? 'Bring in' : 'Import'} ${chosen.length} playlist${chosen.length === 1 ? '' : 's'}`}</button>
      <button class="link" disabled={busy} onclick={close}>{leave ?? (offering ? 'Not now' : 'cancel')}</button>
    </div>
  {:else if offering && busy}
    <p class="muted">Reading your {app} playlists…</p>
  {:else}
    {#if summary}<p>{importSummary(summary)}</p>{/if}
    {#if onPick}
      <div class="actions">
        <button onclick={open}>Try again</button>
        <button class="link" onclick={close}>{leave ?? 'Not now'}</button>
      </div>
    {:else}<button class="link" disabled={busy} onclick={open}>{busy ? `Reading your ${app} library…` : 'Import playlists…'}</button>{/if}
  {/if}
  {#if problem}<p class="error-callout" role="alert">{problem}</p>{/if}
</section>
{/if}

<style>
  .import { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border); font-size: 12px; display: grid; gap: 6px; }
  .line { display: flex; gap: 8px; align-items: baseline; }
  .label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .muted { color: var(--text-subtle); margin: 0; }
  p { margin: 0; color: var(--text-muted); }
  .list { margin: 8px 0; background: var(--bg-sunken); border: 1px solid var(--border-strong); border-radius: var(--radius); overflow: hidden; }
  .all { padding: 8px 12px; border-bottom: 1px solid var(--border); }
  .picked { margin-left: auto; font-variant-numeric: tabular-nums; }
  .tree { display: grid; gap: 6px; max-height: 320px; padding: 10px 12px; overflow-y: auto; }
  .key { display: flex; gap: 8px; align-items: flex-start; padding: 8px 12px; border-top: 1px solid var(--border); line-height: 1.45; }
  .key strong { color: var(--text); font-weight: 500; }
  .smart { display: inline-flex; align-items: center; gap: 4px; }
  .bang { flex: none; width: 14px; height: 14px; border-radius: 50%; background: color-mix(in srgb, var(--accent) 25%, transparent); color: var(--accent-strong); font-size: 10px; font-weight: 700; line-height: 14px; text-align: center; }
  .key .bang { margin-top: 1px; }
  .row { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .row label { display: flex; gap: 6px; align-items: baseline; cursor: pointer; color: var(--text); }
  .sub { color: var(--text-subtle); font-size: 11px; }
  .actions { display: flex; gap: 10px; align-items: center; }
  .error-callout { color: var(--text); }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; justify-self: start; }
  button:not(.link) { font: inherit; font-size: 12px; cursor: pointer; border-radius: var(--radius); padding: 2px 8px; background: var(--bg-input); border: 1px solid var(--border-strong); color: var(--text); }
  button:disabled { opacity: 0.6; cursor: default; }
</style>
