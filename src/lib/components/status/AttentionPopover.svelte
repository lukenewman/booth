<script lang="ts">
  /** The Needs attention icon's popover: one row per kind of problem, each opening the full list. */
  import HubRow from '../hub/HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { statusBar } from '$lib/stores/statusBar.svelte';
  import { explorerState } from '$lib/stores/explorerState.svelte';
  import { attentionSentence } from '$lib/hub';

  const rows = $derived(hub.summary?.attention ?? []);
  function openView() {
    statusBar.close();
    explorerState.setNav({ section: 'library', item: 'attention' });
  }
</script>

<h2>Needs attention</h2>
{#if !hub.summary}
  <p class="muted">Loading…</p>
{:else if rows.length}
  <ul>
    {#each rows as r (r.kind)}
      <HubRow mark="needs" text={attentionSentence(r)} onClick={openView} />
    {/each}
  </ul>
{:else}
  <ul><HubRow mark="done" text="Nothing right now" /></ul>
  <button class="link" onclick={openView}>History</button>
{/if}

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; margin: 8px 0 0; }
  .link { border: 0; background: none; padding: 4px 0 0 30px; color: var(--accent); font: inherit; font-size: 13px; }
  .link:hover { text-decoration: underline; }
</style>
