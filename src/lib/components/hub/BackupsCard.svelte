<script lang="ts">
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup, destinationLabel } from '$lib/stores/backup.svelte';
  import { backedUpLabel, backupNeedsYou } from '$lib/hub';

  const status = $derived(backup.status);
  const flag = $derived(status !== null && hub.summary !== null && backupNeedsYou({ destinations: status.destinations.length, daysSince: status.daysSince, lastBackupAt: status.lastBackupAt }, hub.summary.files.managed));
</script>

<HubCard
  tone="backups"
  title="Backups"
  why="Booth backs up your library to another drive and nudges you when the backup falls behind."
  badge={flag ? '!' : null}
  onGear={() => hub.open('backup')}
  gearLabel="Backup settings"
>
  <ul>
    {#if !status}
      <li class="muted">Loading…</li>
    {:else if status.destinations.length === 0}
      <HubRow mark="needs" text="No backups set up yet">
        {#snippet action()}<button class="hub-btn primary" onclick={() => hub.open('backup')}>Set up a backup</button>{/snippet}
      </HubRow>
    {:else}
      {#each status.destinations as d (d.destination.id)}
        {@const label = destinationLabel(d.destination.path)}
        <HubRow
          mark={d.lastBackupAt ? 'done' : 'needs'}
          text={label}
          small={d.running ? 'backing up…' : d.destination.online ? backedUpLabel(d.daysSince) : `${backedUpLabel(d.daysSince)} · drive not connected`}
        >
          {#snippet action()}
            <button class="hub-btn" disabled={!d.destination.online || status.running} onclick={() => void backup.start({ destinationId: d.destination.id })}>
              {d.running ? 'Backing up…' : 'Back up now'}
            </button>
          {/snippet}
        </HubRow>
      {/each}
    {/if}
    <HubRow mark="later" text="Booth Cloud" small="Your library on your phone, even with your Mac closed. Encrypted cloud backup coming soon.">
      {#snippet action()}<button class="hub-gear" aria-label="Booth Cloud settings" onclick={() => hub.open('cloud')}>⚙</button>{/snippet}
    </HubRow>
  </ul>
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; list-style: none; padding: 8px 0; }
</style>
