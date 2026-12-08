<script lang="ts">
  import BandcampPanel from './BandcampPanel.svelte';
  import RekordboxPanel from './RekordboxPanel.svelte';
  import AnalysisPanel from './AnalysisPanel.svelte';
  import FolderSourcesPanel from './FolderSourcesPanel.svelte';
  import BackupPanel from './BackupPanel.svelte';
  import TakeoverPanel from './TakeoverPanel.svelte';
  import PlaylistImportPanel from './PlaylistImportPanel.svelte';
  // The Mac's Booth Cloud panel; the phone app has none. The flag is spelled out (not CLOUD from
  // $lib/cloudMode): only a literal the build folds keeps the panel, and the QR-code library it
  // loads, out of the cloud bundle.
  const cloudPanel = import.meta.env.VITE_BOOTH_CLOUD === '1' || !(import.meta.env.DEV || import.meta.env.VITE_BOOTH_CLOUD_FEATURE === '1') ? null : import('./CloudPanel.svelte');
  import SyncRunList from './SyncRunList.svelte';
  /**
   * Right-pane surface shown when a Sources rail item is selected with no
   * entity highlighted: the source's panels, then its recent sync runs.
   */
  let {
    sourceId,
    sourceName,
    isStub = false,
    syncing = false,
    reloadKey = 0,
  }: {
    sourceId: string;
    sourceName: string;
    isStub?: boolean;
    syncing?: boolean;
    reloadKey?: number;
  } = $props();
  // A panel that changes what the sync reads asks for the run list again.
  let localReload = $state(0);
  const load = () => localReload++;
</script>


<div class="history">
  <div class="header">
    <span class="dot {sourceId}"></span>
    <span class="name">{sourceName}</span>
    <span class="caption">Sync history</span>
  </div>

  {#if sourceId === 'local'}<BandcampPanel /><RekordboxPanel onConnected={() => void load()} /><AnalysisPanel /><FolderSourcesPanel onChanged={() => void load()} /><PlaylistImportPanel /><PlaylistImportPanel source="rekordbox" app="rekordbox" /><BackupPanel />{#await cloudPanel then m}{#if m}<m.default />{/if}{:catch}<p class="cloud-panel-failed" role="alert">The Booth Cloud panel didn’t load. Reload the page to try again.</p>{/await}<TakeoverPanel />{/if}

  {#if isStub}
    <div class="empty">Source not yet implemented.</div>
  {:else}
    <SyncRunList {sourceId} {syncing} reloadKey={reloadKey + localReload} />
  {/if}
</div>

<style>
  .cloud-panel-failed { color: var(--text-muted); font-size: 12px; margin: 12px 0; }
  .history {
    padding: 18px 20px 24px;
    overflow-y: auto;
    height: 100%;
    font-size: 12px;
  }
  .header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
  }
  .name { color: var(--text); font-weight: 600; }
  .caption { color: var(--text-subtle); margin-left: auto; text-transform: none; letter-spacing: 0; }

  .dot {
    width: 6px; height: 6px; border-radius: 50%;
    flex-shrink: 0;
  }
  .dot.discogs   { background: var(--src-discogs); }
  .dot.local    { background: var(--src-local); }

  .empty {
    color: var(--text-subtle);
    font-size: 11px;
    padding: 8px 0;
  }

</style>
