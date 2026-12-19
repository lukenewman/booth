<script lang="ts">
  /**
   * The library hub's modals: each source's Settings (the panel that lived
   * under Sources → Local, unchanged) and History (its sync runs), plus the
   * takeover panel. Backups and Booth Cloud live in their cards. Mounted once in the shell.
   */
  import Modal from '../Modal.svelte';
  import SyncRunList from '../SyncRunList.svelte';
  import DiscogsConnect from '../DiscogsConnect.svelte';
  import MusicLibraryConnect from '../MusicLibraryConnect.svelte';
  import MusicLiveSwitch from './MusicLiveSwitch.svelte';
  import MusicScopeSetting from './MusicScopeSetting.svelte';
  import PlaylistImportPanel from '../PlaylistImportPanel.svelte';
  import RekordboxPanel from '../RekordboxPanel.svelte';
  import BandcampPanel from '../BandcampPanel.svelte';
  import FolderSourcesPanel from '../FolderSourcesPanel.svelte';
  import DropFolderPanel from '../DropFolderPanel.svelte';
  import TakeoverPanel from '../TakeoverPanel.svelte';
  import { hub, type HubSourceKey } from '$lib/stores/hub.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  const TITLES: Record<HubSourceKey, string> = {
    'apple-music': 'iTunes',
    rekordbox: 'rekordbox',
    discogs: 'Discogs',
    bandcamp: 'Bandcamp',
    folders: 'Folders',
    drop: 'Add to Library',
    takeover: 'Storage',
  };
  const WITH_HISTORY: HubSourceKey[] = ['apple-music', 'rekordbox', 'discogs', 'bandcamp', 'folders'];
  const TABS = [{ id: 'settings', label: 'Settings' }, { id: 'history', label: 'History' }];

  // A panel that changes what the sync reads asks for the run list again.
  let reloadKey = $state(0);
  const bump = () => { reloadKey++; void hub.load(); hub.sourcesChanged(); };

  let disconnecting = $state(false);
  async function disconnect() {
    disconnecting = true;
    await hub.disconnectDiscogs();
    disconnecting = false;
  }

  const key = $derived(hub.modal?.key ?? null);
  const discogsNeedsLogin = $derived(!hub.summary?.sources.discogs.connected || hub.discogsProblem !== null);

  // Connecting iTunes asks about playlists itself; the panel under it would ask twice.
  const connectAsks = $derived(hub.appleMusicConnect && musicLibrary.pick.kind !== 'none' && musicLibrary.pick.kind !== 'done');
  // Set when rekordbox's first import lands, so the playlist picker opens as its last step (BOO-221).
  let offerPlaylists = $state(false);
  // Keeps the switch to reading live showing its progress once the library counts as live.
  let switchingToLive = $state(false);

  $effect(() => {
    if (!hub.modal) { offerPlaylists = false; switchingToLive = false; }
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
        {#if hub.appleMusicConnect}<MusicLibraryConnect onConnected={bump} />
        {:else if hub.summary?.sources.appleMusic && musicLibrary.liveAvailable && (!musicLibrary.live || switchingToLive)}<MusicLiveSwitch onStart={() => (switchingToLive = true)} onSwitched={bump} />{/if}
        {#if !musicLibrary.busy && !connectAsks && !hub.appleMusicConnect && hub.summary?.sources.appleMusic}<MusicScopeSetting onChanged={bump} />{/if}
        {#if !musicLibrary.busy && !connectAsks}<PlaylistImportPanel available={!!hub.summary?.sources.appleMusic} />{/if}
      {:else if key === 'rekordbox'}
        <RekordboxPanel onConnected={bump} onFirstImport={() => (offerPlaylists = true)} />
        <PlaylistImportPanel source="rekordbox" app="rekordbox" offer={offerPlaylists} />
      {:else if key === 'discogs'}
        {#if discogsNeedsLogin}
          <!-- The login's store refreshes the hub, which closes this step. -->
          <DiscogsConnect again={hub.discogsProblem !== null} />
        {:else}
          <p class="connected">
            {#if hub.discogsUsername}Connected as <strong>{hub.discogsUsername}</strong>.{:else}Connected.{/if}
            Booth keeps your library in step with your Discogs collection.
          </p>
          <p class="disconnect"><button class="link" disabled={disconnecting} onclick={disconnect}>Disconnect</button> Records already in Booth stay.</p>
        {/if}
      {:else if key === 'bandcamp'}
        <BandcampPanel />
      {:else if key === 'folders'}
        <FolderSourcesPanel onChanged={bump} />
      {:else if key === 'drop'}
        <DropFolderPanel />
      {:else if key === 'takeover'}
        <TakeoverPanel />
      {/if}
    </Modal>
  {/key}
{/if}

<style>
  .connected { color: var(--text); margin: 4px 0 8px; font-size: 13px; }
  .disconnect { color: var(--text-subtle); margin: 0; font-size: 12px; }
  .link { border: 0; background: none; padding: 0; color: var(--accent-strong); cursor: pointer; font: inherit; }
  .link:hover { text-decoration: underline; }
</style>
