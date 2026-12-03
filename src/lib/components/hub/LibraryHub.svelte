<script lang="ts">
  /**
   * Your library: where someone stands with Booth, in five cards. Each card
   * says why it exists and opens today's panels in a modal.
   */
  import { onMount } from 'svelte';
  import SourcesCard from './SourcesCard.svelte';
  import AttentionCard from './AttentionCard.svelte';
  import BackupsCard from './BackupsCard.svelte';
  import AnalysisCard from './AnalysisCard.svelte';
  import FilesCard from './FilesCard.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup } from '$lib/stores/backup.svelte';
  import { filesHidden, playersName } from '$lib/hub';

  const showFiles = $derived(!!hub.summary && !filesHidden(hub.summary.files, !!playersName(hub.summary.sources)));

  onMount(() => {
    void hub.load();
    void backup.load();
  });
</script>

<div class="hub">
  <h1>Your library</h1>
  <div class="grid">
    <div class="col">
      <SourcesCard />
      <BackupsCard />
    </div>
    <div class="col">
      <AttentionCard />
      <AnalysisCard />
      {#if showFiles}<FilesCard />{/if}
    </div>
  </div>
</div>

<style>
  .hub { padding: 28px 36px 48px; overflow-y: auto; height: 100%; box-sizing: border-box; }
  h1 { font-size: 22px; margin: 0 0 18px; font-weight: 600; }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; max-width: 1080px; align-items: start; }
  .col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  @media (max-width: 900px) {
    .grid { grid-template-columns: minmax(0, 1fr); }
    .hub { padding: 20px 16px 40px; }
  }
</style>
