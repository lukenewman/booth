<script lang="ts">
  /** The backup panel itself (folders, Booth Cloud backup, runs), plus a way into Booth Cloud's own settings. */
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import BackupPanel from '../BackupPanel.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup } from '$lib/stores/backup.svelte';
  import { backupNeedsYou } from '$lib/hub';

  const status = $derived(backup.status);
  const flag = $derived(status !== null && hub.summary !== null && backupNeedsYou({ destinations: status.destinations.length, daysSince: status.daysSince, lastBackupAt: status.lastBackupAt }, hub.summary.files.managed));
</script>

<HubCard
  tone="backups"
  title="Backups"
  why="Booth backs up your library to another drive or to Booth Cloud, and nudges you when the backup falls behind."
  badge={flag ? '!' : null}
>
  <BackupPanel inCard />
  <ul>
    <HubRow mark={status?.cloud?.connected ? 'done' : 'later'} text="Booth Cloud" small={status?.cloud?.connected ? 'Connected. Phones, devices and recovery codes.' : 'Your library on your phone, even with your Mac closed, and an encrypted backup.'}>
      {#snippet action()}<button class="hub-gear" aria-label="Booth Cloud settings" onclick={() => hub.open('cloud')}>⚙</button>{/snippet}
    </HubRow>
  </ul>
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
</style>
