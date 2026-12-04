<script lang="ts">
  /** Dev only (BOO-211): whose grid was right, by kind of difference. Judge tracks from the deck's compare strip. */
  import { onMount } from 'svelte';

  interface Row { diff: string; booth: number; rekordbox: number; both_wrong: number; cant_tell: number; remaining: number }
  let rows = $state<Row[] | null>(null);
  onMount(async () => { rows = await fetch('/api/dev/grid-verdicts?tally=1').then((r) => r.json()); });
</script>

<main>
  <h1>Grid verdicts</h1>
  <p>Judge disagreeing tracks from the deck's compare strip (dev builds only). Verdicts stay on this Mac.</p>
  {#if !rows}
    <p>Loading…</p>
  {:else if !rows.length}
    <p>No disagreeing tracks yet. Import from rekordbox with tracks Booth has analysed.</p>
  {:else}
    <table>
      <thead><tr><th>Difference</th><th>Booth right</th><th>rekordbox right</th><th>Both wrong</th><th>Can't tell</th><th>Left to judge</th></tr></thead>
      <tbody>
        {#each rows as r (r.diff)}
          <tr><td>{r.diff}</td><td>{r.booth}</td><td>{r.rekordbox}</td><td>{r.both_wrong}</td><td>{r.cant_tell}</td><td>{r.remaining}</td></tr>
        {/each}
      </tbody>
    </table>
  {/if}
</main>

<style>
  main { padding: 24px; font-size: 13px; color: var(--text); }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { color: var(--text-muted); }
  table { border-collapse: collapse; margin-top: 12px; }
  th, td { padding: 4px 12px; border-bottom: 1px solid var(--border); text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  th { color: var(--text-muted); font-weight: 500; }
</style>
