<script lang="ts">
  /**
   * The end of Browse → All's search results: a "Search Discogs" row, and once
   * pressed, the Discogs results under the library matches. Discogs is searched
   * only when asked (this row, ⌘↩, a scan), never while typing; editing the
   * search text folds the results back into the row.
   *
   * Result rows are Discogs search hits, not library entities: they carry
   * `data-discogs-hit` so library-only keys (add to playlist, add to crate)
   * skip them, and they can't be dragged onto a playlist.
   */
  import type { createExplorerController } from '$lib/stores/explorerController.svelte';
  import { explorerState } from '$lib/stores/explorerState.svelte';
  import ReleaseRow from './ReleaseRow.svelte';
  import RunoutFilter from './RunoutFilter.svelte';
  import SessionLog from './SessionLog.svelte';

  let {
    c,
    connected,
    needsLogin = false,
    onConnect,
  }: {
    c: ReturnType<typeof createExplorerController>;
    connected: boolean;
    needsLogin?: boolean;
    onConnect: () => void;
  } = $props();

  const q = $derived(explorerState.q.trim());
  const runoutEmpty = $derived(
    c.drilledMaster && c.runoutQuery.trim()
      ? (c.runoutStatus && c.runoutStatus.loaded < c.runoutStatus.total ? 'No match yet…' : 'No version matches that runout')
      : 'Nothing on Discogs for that.',
  );
</script>

{#if c.discogsAvailable}
  <div class="discogs-block">
    {#if !connected}
      <button type="button" class="row-btn discogs-search" onclick={onConnect}>
        <span class="label">{needsLogin ? 'Log in to Discogs again to search it' : 'Connect Discogs to search it'}</span>
      </button>
    {:else if !c.discogsOpen}
      <button type="button" class="row-btn discogs-search" onclick={() => void c.searchDiscogs()}>
        <span class="label"><span aria-hidden="true">🔍</span> Search Discogs for “{q}”</span>
        <kbd>⌘↩</kbd>
      </button>
    {:else}
      <div class="heading">On Discogs</div>
      {#if c.discogsLoading}
        <div class="note">Searching Discogs…</div>
      {:else}
        {#if c.drilledMaster}
          <button type="button" class="drill-back" onclick={c.popDrill}>
            ← {c.drilledMaster.versionCount} versions of “{c.drilledMaster.title}”
          </button>
          <RunoutFilter bind:value={c.runoutQuery} status={c.runoutStatus} />
        {/if}
        {#each c.addItems as item (item.id)}
          <button
            type="button"
            class="row-btn hit"
            class:selected={item.id === explorerState.id}
            data-id={item.id}
            data-discogs-hit=""
            draggable="false"
            onclick={() => c.onAddRowSelect(item.id)}
          >
            <ReleaseRow {item} />
          </button>
        {:else}
          <div class="note">{runoutEmpty}</div>
        {/each}
      {/if}
      <SessionLog onUndo={c.handleUndo} />
    {/if}
  </div>
{/if}

<style>
  .discogs-block { margin-top: 14px; border-top: 1px solid var(--border); }
  .row-btn {
    display: block;
    width: 100%;
    background: transparent;
    border: 0;
    padding: 0;
    text-align: left;
    cursor: pointer;
    color: inherit;
    font: inherit;
  }
  .row-btn + .row-btn { border-top: 1px solid rgba(255, 255, 255, 0.025); }
  .row-btn:hover { background: var(--bg-row-hover); }
  .row-btn.selected { background: var(--accent-bg); }
  .discogs-search {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    color: var(--text-muted);
    font-size: 12px;
  }
  .discogs-search:hover, .discogs-search:focus-visible { color: var(--text); }
  kbd {
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-subtle);
  }
  .heading {
    padding: 10px 14px 6px;
    color: var(--text-subtle);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .note { padding: 12px 14px; color: var(--text-subtle); font-size: 12px; }
  .drill-back {
    display: block;
    width: 100%;
    text-align: left;
    background: transparent;
    border: 0;
    border-bottom: 1px solid var(--border);
    color: var(--text-muted);
    font-family: inherit;
    font-size: 12px;
    padding: 8px 14px;
    cursor: pointer;
  }
  .drill-back:hover { color: var(--text); }
</style>
