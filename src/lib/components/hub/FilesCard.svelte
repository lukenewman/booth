<script lang="ts">
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup } from '$lib/stores/backup.svelte';
  import { filesSteps, playersName, type StepKey } from '$lib/hub';

  const files = $derived(hub.summary?.files ?? null);
  // Only the players actually connected are named; with neither, there's nothing to hand over to.
  const players = $derived(hub.summary ? playersName(hub.summary.sources) : null);
  const steps = $derived(files ? filesSteps(files, (backup.status?.destinations.length ?? 0) > 0, !!players) : []);
  const titles = $derived<Record<StepKey, string>>({
    backup: 'Back up first',
    manage: 'Let Booth manage your files',
    handover: `Point ${players} at Booth’s copies`,
    clear: 'Delete the old copies',
  });
  const why = $derived(
    'Booth can manage your files directly, keeping notes, stars and other metadata in the files themselves. '
      + 'It works on its own copies, so you can move over at your own pace.'
      + (players ? ' Your other music apps can then be pointed at those copies.' : ''),
  );
</script>

<HubCard
  tone="files"
  title="Your files"
  {why}
>
  {#if files}
    <ul>
      {#each steps as s (s.key)}
        <HubRow
          mark={s.mark === 'done' ? 'done' : s.mark === 'current' ? 'current' : 'later'}
          text={titles[s.key]}
          small={s.note}
          dim={s.locked}
          highlight={s.mark === 'current'}
          progress={s.key === 'manage' && files.managed > 0 ? { value: files.managed, max: files.releases } : null}
        >
          {#snippet action()}
            {#if s.key === 'backup'}
              <button class="hub-btn primary" disabled={backup.adding.busy} onclick={() => backup.chooseAndAdd()}>{backup.adding.busy ? 'Choosing…' : 'Set up a backup'}</button>
            {:else if s.key === 'manage' && s.mark !== 'done'}
              <button class="hub-btn {s.mark === 'current' ? 'primary' : ''}" onclick={() => hub.open('takeover')}>Manage more</button>
            {/if}
          {/snippet}
        </HubRow>
      {/each}
    </ul>
  {/if}
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
</style>
