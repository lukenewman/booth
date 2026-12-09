<script lang="ts">
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub, type HubSourceKey } from '$lib/stores/hub.svelte';
  import { importedLabel, syncedLabel, dropStatus } from '$lib/hub';
  import { agoText } from '$lib/cloudPanel';

  const s = $derived(hub.summary?.sources ?? null);
  const localBusy = $derived(hub.syncing !== null);
  const drop = $derived(hub.summary?.drop ?? null);
  const folderName = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
</script>

{#snippet connectedActions(key: HubSourceKey, which: 'local' | 'discogs', name: string, lastSyncedAt: string | null)}
  <span class="hub-when">{hub.syncing === which ? 'syncing…' : syncedLabel(lastSyncedAt)}</span>
  <button class="hub-btn" disabled={localBusy} onclick={() => void hub.sync(which)}>{hub.syncing === which ? 'Syncing…' : 'Sync now'}</button>
  <button class="hub-gear" aria-label="{name} settings" onclick={() => hub.open(key)}>⚙</button>
{/snippet}

{#snippet connect(key: HubSourceKey, label = 'Connect')}
  <button class="hub-btn" onclick={() => hub.open(key)}>{label}</button>
{/snippet}

{#snippet reconnect()}
  <button class="hub-btn primary" onclick={() => hub.open('discogs')}>Reconnect</button>
{/snippet}

<HubCard tone="sources" title="Sources" why="Your library comes from multiple places. Connect them here to bring them into Booth.">
  {#if s}
    <ul>
      {#if drop}
        <HubRow mark="drop" apart text="Add to Library" small="Drop downloads into {drop.path}" note={dropStatus(drop, agoText) || null}>
          {#snippet action()}
            <button class="hub-btn" disabled={hub.droppingCheck || drop.syncing} onclick={() => void hub.checkDrop()}>{hub.droppingCheck ? 'Checking…' : 'Check now'}</button>
            <button class="hub-btn" onclick={() => void hub.reveal(drop.path)}>Show in Finder</button>
            <button class="hub-gear" aria-label="Add to Library settings" onclick={() => hub.open('drop')}>⚙</button>
          {/snippet}
        </HubRow>
      {/if}

      {#if s.appleMusic}
        <HubRow mark="done" text="iTunes">
          {#snippet action()}{@render connectedActions('apple-music', 'local', 'iTunes', s.localLastSyncedAt)}{/snippet}
        </HubRow>
      {:else}
        <HubRow mark="add" dim text="iTunes" small="your songs and playlists">
          {#snippet action()}{@render connect('apple-music')}{/snippet}
        </HubRow>
      {/if}

      {#if s.rekordbox}
        <!-- Read only when you import, never by a sync (BOO-146). -->
        <HubRow mark="done" text="rekordbox">
          {#snippet action()}
            <span class="hub-when">{importedLabel(s.rekordboxImportedAt)}</span>
            <button class="hub-btn" onclick={() => hub.open('rekordbox')}>Import</button>
            <button class="hub-gear" aria-label="rekordbox settings" onclick={() => hub.open('rekordbox')}>⚙</button>
          {/snippet}
        </HubRow>
      {:else}
        <HubRow mark="add" dim text="rekordbox" small="cues, grids and playlists">
          {#snippet action()}{@render connect('rekordbox')}{/snippet}
        </HubRow>
      {/if}

      {#if hub.discogsProblem}
        <HubRow mark="needs" text="Discogs" small="needs reconnecting">
          {#snippet action()}{@render reconnect()}{/snippet}
        </HubRow>
      {:else if s.discogs.connected}
        <HubRow mark="done" text="Discogs">
          {#snippet action()}{@render connectedActions('discogs', 'discogs', 'Discogs', s.discogs.lastSyncedAt)}{/snippet}
        </HubRow>
      {:else}
        <HubRow mark="add" dim text="Discogs" small="your record collection">
          {#snippet action()}{@render connect('discogs')}{/snippet}
        </HubRow>
      {/if}

      {#if s.bandcamp}
        <HubRow mark="done" text="Bandcamp">
          {#snippet action()}{@render connectedActions('bandcamp', 'local', 'Bandcamp', s.localLastSyncedAt)}{/snippet}
        </HubRow>
      {:else}
        <HubRow mark="add" dim text="Bandcamp" small="genres and styles from your purchases">
          {#snippet action()}{@render connect('bandcamp')}{/snippet}
        </HubRow>
      {/if}

      {#each s.folders as f (f.id)}
        <HubRow
          mark="done"
          text={folderName(f.path)}
          small={f.online === false ? 'not connected right now' : null}
        >
          {#snippet action()}{@render connectedActions('folders', 'local', folderName(f.path), s.localLastSyncedAt)}{/snippet}
        </HubRow>
      {/each}

      <HubRow mark="add" dim text="Add a folder" small="downloads, old USB dumps, an external drive">
        {#snippet action()}{@render connect('folders', 'Add')}{/snippet}
      </HubRow>
    </ul>
  {:else}
    <p class="loading">Loading…</p>
  {/if}
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .loading { color: var(--text-subtle); font-size: 12px; }
</style>
