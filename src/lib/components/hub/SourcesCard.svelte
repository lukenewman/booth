<script lang="ts">
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub, type HubSourceKey } from '$lib/stores/hub.svelte';
  import { importedLabel, syncedLabel } from '$lib/hub';

  const s = $derived(hub.summary?.sources ?? null);
  const localBusy = $derived(hub.syncing !== null);
  const folderName = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
</script>

{#snippet connectedActions(key: HubSourceKey, which: 'local' | 'discogs', name: string)}
  <button class="hub-btn" disabled={localBusy} onclick={() => void hub.sync(which)}>{hub.syncing === which ? 'Syncing…' : 'Sync now'}</button>
  <button class="hub-gear" aria-label="{name} settings" onclick={() => hub.open(key)}>⚙</button>
{/snippet}

{#snippet connect(key: HubSourceKey, label = 'Connect')}
  <button class="hub-btn" onclick={() => hub.open(key)}>{label}</button>
{/snippet}

{#snippet reconnect()}
  <button class="hub-btn primary" onclick={() => hub.open('discogs')}>Reconnect</button>
{/snippet}

<HubCard tone="sources" title="Sources" why="Booth reads your music where it already lives. Nothing is moved or changed.">
  {#if s}
    <ul>
      {#if s.appleMusic}
        <HubRow mark="done" text="Apple Music" when={hub.syncing === 'local' ? 'syncing…' : syncedLabel(s.localLastSyncedAt)}>
          {#snippet action()}{@render connectedActions('apple-music', 'local', 'Apple Music')}{/snippet}
        </HubRow>
      {:else}
        <HubRow mark="add" dim text="Apple Music" small="your songs and playlists">
          {#snippet action()}{@render connect('apple-music')}{/snippet}
        </HubRow>
      {/if}

      {#if s.rekordbox}
        <!-- Read only when you import, never by a sync (BOO-146). -->
        <HubRow mark="done" text="rekordbox" when={importedLabel(s.rekordboxImportedAt)}>
          {#snippet action()}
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
        <HubRow mark="needs" text="Discogs stopped accepting Booth’s key">
          {#snippet action()}{@render reconnect()}{/snippet}
        </HubRow>
      {:else if s.discogs.connected}
        <HubRow mark="done" text="Discogs" when={hub.syncing === 'discogs' ? 'syncing…' : syncedLabel(s.discogs.lastSyncedAt)}>
          {#snippet action()}{@render connectedActions('discogs', 'discogs', 'Discogs')}{/snippet}
        </HubRow>
      {:else}
        <HubRow mark="add" dim text="Discogs" small="your record collection">
          {#snippet action()}{@render connect('discogs')}{/snippet}
        </HubRow>
      {/if}

      {#if s.bandcamp}
        <HubRow mark="done" text="Bandcamp" when={hub.syncing === 'local' ? 'syncing…' : syncedLabel(s.localLastSyncedAt)}>
          {#snippet action()}{@render connectedActions('bandcamp', 'local', 'Bandcamp')}{/snippet}
        </HubRow>
      {:else}
        <HubRow mark="add" dim text="Bandcamp" small="purchases and downloads">
          {#snippet action()}{@render connect('bandcamp')}{/snippet}
        </HubRow>
      {/if}

      {#each s.folders as f (f.id)}
        <HubRow
          mark="done"
          text={folderName(f.path)}
          when={hub.syncing === 'local' ? 'syncing…' : syncedLabel(s.localLastSyncedAt)}
          small={f.online === false ? 'not connected right now' : null}
        >
          {#snippet action()}{@render connectedActions('folders', 'local', folderName(f.path))}{/snippet}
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
