<script lang="ts">
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { attentionSentence, attentionTotal } from '$lib/hub';
  import { explorerState } from '$lib/stores/explorerState.svelte';

  const rows = $derived(hub.summary?.attention ?? []);
  const total = $derived(attentionTotal(rows));
  const openView = () => explorerState.setNav({ section: 'library', item: 'attention' });
</script>

<HubCard
  tone="attention"
  title="Needs attention"
  why="Things Booth noticed but won't decide for you, like the same song in two places. Nothing is deleted without you."
  badge={total > 0 ? total.toLocaleString() : null}
>
  {#if !hub.summary}
    <p class="muted">Loading…</p>
  {:else if rows.length}
    <ul>
      {#each rows as r (r.kind)}
        <HubRow mark="needs" text={attentionSentence({ ...r, count: r.count })} onClick={openView} />
      {/each}
    </ul>
  {:else}
    <ul><HubRow mark="done" text="Nothing right now" /></ul>
    <button class="link" onclick={openView}>See what’s been settled</button>
  {/if}
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; }
  .link { border: 0; background: none; padding: 4px 0 0 30px; color: var(--accent); font: inherit; font-size: 13px; cursor: pointer; }
  .link:hover { text-decoration: underline; }
</style>
