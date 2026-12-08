<script lang="ts">
  /**
   * One row per backup: where, how current, Back up now, and a bar while it
   * runs. Booth Cloud is one row: its backup offer, then a backup like the
   * others; its gear opens the connection's settings. Verifying, removing and
   * adding folders stay in the gear's panel.
   */
  import { untrack } from 'svelte';
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import RecoveryCodes from '../RecoveryCodes.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup, destinationLabel, formatBytes, type DestinationStatus } from '$lib/stores/backup.svelte';
  import { backedUpLabel, backupNeedsYou } from '$lib/hub';
  import { backupProgress, formatRemaining, type ProgressSample } from '$lib/backupEta';
  import { CLOUD_FEATURE } from '$lib/cloudFeature';

  const status = $derived(backup.status);
  const flag = $derived(status !== null && hub.summary !== null && backupNeedsYou({ destinations: status.destinations.length, daysSince: status.daysSince, lastBackupAt: status.lastBackupAt }, hub.summary.files.managed));
  const folders = $derived(status?.destinations.filter((d) => d.destination.kind === 'folder') ?? []);
  const cloudDest = $derived(status?.destinations.find((d) => d.destination.kind === 'cloud') ?? null);
  const cloudConnected = $derived(!!status?.cloud?.connected);

  // Bytes sampled at each poll while a backup runs, for time left (same rule as the panel).
  let samples = $state<Record<string, ProgressSample[]>>({});
  const runKey = (d: DestinationStatus) => `${d.destination.id}:${d.running?.startedAt}`;
  $effect(() => {
    const now = Date.now();
    for (const d of status?.destinations ?? []) {
      if (!d.running?.filesTotal) continue;
      const key = runKey(d);
      const bytes = d.running.bytesDone;
      untrack(() => { samples[key] = [...(samples[key] ?? []).filter((x) => x.at > now - 120_000), { at: now, bytes }]; });
    }
  });

  function line(d: DestinationStatus): string {
    if (d.running) {
      if (!d.running.filesTotal) return 'Looking at what needs copying…';
      const p = backupProgress(samples[runKey(d)] ?? [{ at: Date.now(), bytes: d.running.bytesDone }], d.running.bytesTotal);
      const left = p.remainingMs !== null ? ` · ${formatRemaining(p.remainingMs)}` : '';
      return `Backing up · ${p.percent}% of ${formatBytes(d.running.bytesTotal)}${left}`;
    }
    if (d.destination.kind === 'cloud' && d.destination.needsCode) return 'Paused: needs a recovery code (⚙ Backups settings)';
    if (!d.destination.online) return `${backedUpLabel(d.daysSince)} · ${d.destination.kind === 'cloud' ? 'can’t be reached' : 'drive not connected'}`;
    if (d.lastRun && d.lastRun.state === 'stopped') return `${backedUpLabel(d.daysSince)} · stopped part-way, carries on next time`;
    if (d.lastRun && d.lastRun.state === 'failed') return `${backedUpLabel(d.daysSince)} · ${d.destination.kind === 'cloud' ? 'interrupted, carries on by itself' : 'last backup failed'}`;
    const behind = d.releasesNotBackedUp ? ` · ${d.releasesNotBackedUp.toLocaleString()} release${d.releasesNotBackedUp === 1 ? '' : 's'} to ${d.destination.kind === 'cloud' ? 'upload' : 'copy'}` : '';
    return `${backedUpLabel(d.daysSince)}${behind}`;
  }
  const mark = (d: DestinationStatus) => (d.running ? 'current' : d.lastBackupAt && !d.releasesNotBackedUp ? 'done' : 'needs');
  // Under the bar. Quitting marks the run stopped; the next sync an hour on starts it again, and nothing finished is sent twice.
  const note = (d: DestinationStatus) => (d.running?.filesTotal && d.destination.kind === 'cloud' ? 'Fine to quit Booth or close the lid: it carries on where it left off.' : null);
  const bar = (d: DestinationStatus) => (d.running?.filesTotal ? { value: d.running.bytesDone, max: d.running.bytesTotal } : null);

  // Turning Booth Cloud's backup on shows the new codes here, once.
  let codes = $state<string[] | null>(null);
  let turningOn = $state(false);
  let cloudProblem = $state<string | null>(null);
  async function turnOnCloud() {
    turningOn = true;
    cloudProblem = null;
    const r = await backup.enableCloud();
    turningOn = false;
    if (r.needsCode) { hub.open('backup'); return; }
    if (r.error) { cloudProblem = r.error; return; }
    if (r.codes) codes = r.codes;
  }
</script>

{#snippet backUpNow(d: DestinationStatus)}
  {#if d.running}
    <button class="hub-btn" onclick={() => backup.stop()}>Stop</button>
  {:else}
    <button class="hub-btn" disabled={!d.destination.online || !!status?.running} onclick={() => void backup.start({ destinationId: d.destination.id })}>Back up now</button>
  {/if}
{/snippet}

<HubCard
  tone="backups"
  title="Backups"
  why={CLOUD_FEATURE ? 'Booth backs up your library to another drive or to Booth Cloud, and nudges you when the backup falls behind.' : 'Booth backs up your library to another drive and nudges you when the backup falls behind.'}
  badge={flag ? '!' : null}
  onGear={() => hub.open('backup')}
  gearLabel="Backup settings"
>
  {#if codes}
    <RecoveryCodes codes={codes} note="These codes are now the only way to get your backup back if this Mac is lost. Keep them somewhere safe: Booth doesn’t keep a copy." onDone={() => (codes = null)} />
  {/if}
  <ul>
    {#if !status}
      <li class="muted">Loading…</li>
    {:else}
      {#if folders.length === 0 && !cloudDest}
        <HubRow mark="needs" text="No backups set up yet">
          {#snippet action()}<button class="hub-btn primary" onclick={() => hub.open('backup')}>Set up a backup</button>{/snippet}
        </HubRow>
      {/if}
      {#each folders as d (d.destination.id)}
        <HubRow mark={mark(d)} text={destinationLabel(d.destination.path)} small={line(d)} progress={bar(d)}>
          {#snippet action()}{@render backUpNow(d)}{/snippet}
        </HubRow>
      {/each}
      {#if CLOUD_FEATURE && cloudDest}
        <HubRow mark={mark(cloudDest)} text="Booth Cloud" small={line(cloudDest)} progress={bar(cloudDest)} note={note(cloudDest)}>
          {#snippet action()}{@render backUpNow(cloudDest)}<button class="hub-gear" aria-label="Booth Cloud settings" onclick={() => hub.open('cloud')}>⚙</button>{/snippet}
        </HubRow>
      {:else if CLOUD_FEATURE && cloudConnected}
        <HubRow mark="later" text="Booth Cloud" small={cloudProblem ?? 'Syncing with your phone. Can also keep an encrypted copy of your whole library.'}>
          {#snippet action()}<button class="hub-btn" disabled={turningOn} onclick={turnOnCloud}>{turningOn ? 'Turning on…' : 'Turn on backup'}</button><button class="hub-gear" aria-label="Booth Cloud settings" onclick={() => hub.open('cloud')}>⚙</button>{/snippet}
        </HubRow>
      {:else if CLOUD_FEATURE}
        <HubRow mark="later" text="Booth Cloud" small="Your library on your phone, even with your Mac closed, and an encrypted backup.">
          {#snippet action()}<button class="hub-gear" aria-label="Booth Cloud settings" onclick={() => hub.open('cloud')}>⚙</button>{/snippet}
        </HubRow>
      {/if}
    {/if}
  </ul>
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; list-style: none; padding: 8px 0; }
</style>
