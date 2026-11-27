<script lang="ts">
  /** A track row's gig-readiness: ✓ ready, or what's missing. Nothing for a track with no audio file. */
  import { prepSummary, type Prep } from '$lib/deck/prep';
  let { prep }: { prep: Prep | null } = $props();
  const label = $derived(!prep ? '' : prep.ready ? '✓' : prep.analysing ? '…' : prep.noGrid ? 'No grid' : prep.gridUnsure ? 'Grid?' : 'No cues');
</script>

{#if prep}
  <span class="prep" class:ready={prep.ready} class:warn={!prep.ready && !prep.analysing} title={prepSummary(prep)} aria-label={prepSummary(prep)}>{label}</span>
{:else}
  <span class="prep"></span>
{/if}

<style>
  .prep { font-size: 10.5px; white-space: nowrap; color: var(--text-subtle); text-align: center; }
  .ready { color: var(--ok, var(--text-muted)); }
  .warn { color: var(--warn); }
</style>
