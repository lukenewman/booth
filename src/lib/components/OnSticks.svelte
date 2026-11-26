<script lang="ts">
  /** "On Gig stick, Saturday stick" in a playlist's header. Laptop only. */
  import { CLOUD } from '$lib/cloudMode';
  import { explorerState } from '$lib/stores/explorerState.svelte';

  let { playlistId }: { playlistId: string } = $props();
  let on = $state<{ id: string; name: string }[]>([]);

  $effect(() => {
    const id = playlistId;
    on = [];
    if (CLOUD) return;
    fetch(`/api/sticks/for-playlist/${id}`)
      .then((r) => (r.ok ? r.json() : { sticks: [] }))
      .then((b) => { if (id === playlistId) on = b.sticks; })
      .catch(() => {});
  });
</script>

{#if on.length}
  <span class="on-sticks">On {#each on as s, i (s.id)}{#if i > 0}{', '}{/if}<button class="link" onclick={() => explorerState.setNav({ section: 'stick', item: s.id })}>{s.name}</button>{/each}</span>
{/if}

<style>
  .on-sticks { font-size: 12px; color: var(--text-subtle); }
  .link { background: none; border: 0; padding: 0; color: var(--text-muted); cursor: pointer; font: inherit; text-decoration: underline; }
</style>
