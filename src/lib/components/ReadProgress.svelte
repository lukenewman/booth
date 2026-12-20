<script lang="ts">
  /** How far reading the Music app's library has got. Nothing until the first track: opening the library says nothing about how long it takes. */
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  const fmt = new Intl.NumberFormat();
  const at = $derived(musicLibrary.reading);
</script>

{#if at}
  <div class="read">
    <progress max={at.total} value={at.done} aria-label="Reading your iTunes library"></progress>
    <span>{fmt.format(at.done)} of {fmt.format(at.total)} tracks read</span>
  </div>
{/if}

<style>
  .read { display: flex; flex-direction: column; gap: 5px; width: 100%; max-width: 320px; color: var(--text-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  progress { appearance: none; width: 100%; height: 5px; border: 0; border-radius: 3px; overflow: hidden; background: var(--border-strong); }
  progress::-webkit-progress-bar { background: var(--border-strong); }
  progress::-webkit-progress-value { background: var(--accent); transition: width 0.4s linear; }
  progress::-moz-progress-bar { background: var(--accent); }
</style>
