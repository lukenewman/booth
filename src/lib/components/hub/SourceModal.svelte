<script lang="ts">
  /**
   * The library hub's modals: each source's Settings (the panel that lived
   * under Sources → Local, unchanged) and History (its sync runs), plus the
   * backup, Booth Cloud, analysis and takeover panels. Mounted once in the shell.
   */
  import Modal from '../Modal.svelte';
  import SyncRunList from '../SyncRunList.svelte';
  import DiscogsConnect from '../DiscogsConnect.svelte';
  import MusicLibraryConnect from '../MusicLibraryConnect.svelte';
  import PlaylistImportPanel from '../PlaylistImportPanel.svelte';
  import RekordboxPanel from '../RekordboxPanel.svelte';
  import BandcampPanel from '../BandcampPanel.svelte';
  import FolderSourcesPanel from '../FolderSourcesPanel.svelte';
  import BackupPanel from '../BackupPanel.svelte';
  import AnalysisPanel from '../AnalysisPanel.svelte';
  import TakeoverPanel from '../TakeoverPanel.svelte';
  import { hub, type HubSourceKey } from '$lib/stores/hub.svelte';
  // Same guard as SyncRunHistory: only a literal the build folds keeps the panel out of the cloud bundle.
  const cloudPanel = import.meta.env.VITE_BOOTH_CLOUD === '1' || !(import.meta.env.DEV || import.meta.env.VITE_BOOTH_CLOUD_FEATURE === '1') ? null : import('../CloudPanel.svelte');

  const TITLES: Record<HubSourceKey, string> = {
    'apple-music': 'iTunes',
    rekordbox: 'rekordbox',
    discogs: 'Discogs',
    bandcamp: 'Bandcamp',
    folders: 'Folders',
    backup: 'Backups',
    cloud: 'Booth Cloud',
    analysis: 'Analysis',
    takeover: 'Your files',
  };
  const WITH_HISTORY: HubSourceKey[] = ['apple-music', 'rekordbox', 'discogs', 'bandcamp', 'folders'];
  const TABS = [{ id: 'settings', label: 'Settings' }, { id: 'history', label: 'History' }];

  // A panel that changes what the sync reads asks for the run list again.
  let reloadKey = $state(0);
  let replacingKey = $state(false);
  const bump = () => { reloadKey++; void hub.load(); hub.sourcesChanged(); };

  const key = $derived(hub.modal?.key ?? null);
  const discogsNeedsKey = $derived(!hub.summary?.sources.discogs.connected || hub.discogsProblem !== null || replacingKey);

  // Set when a connect finishes, so the playlist picker opens as its last step (BOO-221).
  let offerPlaylists = $state(false);

  $effect(() => {
    if (!hub.modal) { replacingKey = false; offerPlaylists = false; }
  });
  // A connect in one source's window offers only there.
  $effect(() => {
    void key;
    offerPlaylists = false;
  });
</script>

{#if hub.modal && key}
  {#key key}
    <Modal
      title={TITLES[key]}
      onClose={() => hub.close()}
      tabs={WITH_HISTORY.includes(key) ? TABS : undefined}
      bind:tab={() => hub.modal?.tab, (t) => { if (hub.modal && (t === 'settings' || t === 'history')) hub.modal.tab = t; }}
    >
      {#if WITH_HISTORY.includes(key) && hub.modal.tab === 'history'}
        <SyncRunList sourceId={key === 'discogs' ? 'discogs' : 'local'} syncing={hub.syncing === (key === 'discogs' ? 'discogs' : 'local')} {reloadKey} />
      {:else if key === 'apple-music'}
        {#if hub.appleMusicConnect}<MusicLibraryConnect onConnected={({ failed }) => { bump(); if (!failed) offerPlaylists = true; }} />{/if}
        <PlaylistImportPanel available={!!hub.summary?.sources.appleMusic} offer={offerPlaylists} />
      {:else if key === 'rekordbox'}
        <RekordboxPanel onConnected={bump} onFirstImport={() => (offerPlaylists = true)} />
        <PlaylistImportPanel source="rekordbox" app="rekordbox" offer={offerPlaylists} />
      {:else if key === 'discogs'}
        {#if discogsNeedsKey}
          <DiscogsConnect
            reason={hub.discogsProblem ?? (hub.summary?.sources.discogs.connected ? undefined : 'no_token')}
            onConnected={() => { hub.discogsProblem = null; void hub.load(); hub.sourcesChanged(); }}
          />
        {:else}
          <p class="connected">Connected. Booth keeps your library in step with your Discogs collection.</p>
          <button class="link" onclick={() => (replacingKey = true)}>Replace key</button>
        {/if}
      {:else if key === 'bandcamp'}
        <BandcampPanel />
      {:else if key === 'folders'}
        <FolderSourcesPanel onChanged={bump} />
      {:else if key === 'backup'}
        <BackupPanel />
      {:else if key === 'cloud'}
        {#await cloudPanel then m}{#if m}<m.default />{/if}{:catch}<p class="failed" role="alert">The Booth Cloud panel didn’t load. Reload the page to try again.</p>{/await}
      {:else if key === 'analysis'}
        <AnalysisPanel />
      {:else if key === 'takeover'}
        <TakeoverPanel />
      {/if}
    </Modal>
  {/key}
{/if}

<style>
  .connected { color: var(--text); margin: 4px 0 8px; font-size: 13px; }
  .link { border: 0; background: none; padding: 0; color: var(--accent-strong); cursor: pointer; font: inherit; }
  .link:hover { text-decoration: underline; }
  .failed { color: var(--text-muted); font-size: 12px; margin: 12px 0; }
</style>
