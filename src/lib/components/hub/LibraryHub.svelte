<script lang="ts">
  /**
   * Settings: where the music comes from, what backs it up and where Booth
   * keeps its copies, in three cards (four with Booth Cloud). Each card says
   * why it exists; sources and storage open their panels in a modal. Analysis
   * and Needs attention live in the title bar (BOO-318).
   */
  import { onMount } from 'svelte';
  import SourcesCard from './SourcesCard.svelte';
  import BackupsCard from './BackupsCard.svelte';
  import StorageCard from './StorageCard.svelte';
  import UsageSetting from '../usage/UsageSetting.svelte';
  import FeedbackRow from '../feedback/FeedbackRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup } from '$lib/stores/backup.svelte';
  // Booth Cloud's card only in builds that have it (BOO-238); the literal folds, so release builds don't carry it.
  const cloudCard = import.meta.env.VITE_BOOTH_CLOUD !== '1' && (import.meta.env.DEV || import.meta.env.VITE_BOOTH_CLOUD_FEATURE === '1') ? import('./BoothCloudCard.svelte') : null;

  onMount(() => {
    void hub.load();
    void backup.load();
  });

  // A source is connected but its first sync runs in the background (a big folder): look again until it brings
  // something in, so Storage's numbers and steps appear on their own (BOO-245).
  const waitingForFirstSync = $derived(!!hub.summary && hub.summary.sources.anyConnected && !hub.summary.hasLibrary);
  $effect(() => {
    if (!waitingForFirstSync) return;
    const t = setInterval(() => void hub.load(), 5000);
    return () => clearInterval(t);
  });

  // Something is waiting in the drop folder or being added: look again every 3 s so the row moves on its own.
  const dropBusy = $derived(!!hub.summary && (hub.summary.drop.waiting > 0 || hub.summary.drop.syncing));
  $effect(() => {
    if (!dropBusy) return;
    const t = setInterval(() => void hub.load(), 3000);
    return () => clearInterval(t);
  });
</script>

<div class="hub">
  <h1>Settings</h1>
  <div class="grid">
    <div class="col">
      <SourcesCard />
    </div>
    <div class="col">
      <BackupsCard />
      {#if cloudCard}{#await cloudCard then m}<m.default />{/await}{/if}
      <StorageCard />
    </div>
  </div>
  <UsageSetting />
  <FeedbackRow />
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
