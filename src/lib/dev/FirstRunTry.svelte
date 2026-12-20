<script lang="ts">
  /** The pretend first run with its controls (BOO-205): for judging order, pace and dead ends. Dev only. */
  import type { Behaviour } from './fakeServer';

  const SOURCES = [['itunes', 'iTunes'], ['rekordbox', 'rekordbox'], ['folder', 'A folder'], ['discogs', 'Discogs']] as const;
  const HOW: [Behaviour, string][] = [['works', 'works'], ['slow', 'is slow (25 s)'], ['empty', 'is empty'], ['blocked', 'can’t be reached'], ['fails', 'fails while reading']];

  let how = $state<Record<string, Behaviour>>({ itunes: 'works', rekordbox: 'works', folder: 'works', discogs: 'works' });
  let round = $state(0);
  const src = $derived(`/dev/first-run/frame?try=${round}&${new URLSearchParams(how)}`);
</script>

<div class="try">
  <header>
    <strong>Pretend first run</strong>
    {#each SOURCES as [kind, name] (kind)}
      <label>{name} <select bind:value={how[kind]}>{#each HOW as [value, label] (value)}<option {value}>{label}</option>{/each}</select></label>
    {/each}
    <button onclick={() => round++}>Start over</button>
    <span>Nothing here is real: logging in to Discogs finishes by itself. Changing a source starts over.</span>
    <a href="/dev/first-run">Every state</a>
  </header>
  {#key src}<iframe title="Pretend first run" {src}></iframe>{/key}
</div>

<style>
  .try { display: flex; flex-direction: column; height: 100dvh; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 8px 14px; background: var(--bg-raised); border-bottom: 1px solid var(--border-strong); font-size: 12px; }
  header span { flex: 1; color: var(--text-subtle); }
  select, button { font: inherit; background: var(--bg-input); color: var(--text); border: 1px solid var(--border-strong); border-radius: 4px; padding: 3px 6px; }
  a { color: var(--accent-strong); }
  iframe { flex: 1; width: 100%; border: 0; }
</style>
