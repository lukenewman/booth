<script lang="ts">
  /**
   * Every backup folder as a row: where, how current, Back up now (Stop while
   * running) and a bar. ⋯ opens the row: what the last run did, Verify and
   * Remove. Adding a folder is the last row. Booth Cloud is one line that
   * points at its own card (BOO-236, BOO-237).
   */
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup, destinationLabel, type DestinationStatus } from '$lib/stores/backup.svelte';
  import { backupNeedsYou } from '$lib/hub';
  import { backupDetails, backupLine, backupMark } from '$lib/backupRow';
  import { CLOUD_FEATURE } from '$lib/cloudFeature';

  const status = $derived(backup.status);
  const flag = $derived(status !== null && hub.summary !== null && backupNeedsYou({ destinations: status.destinations.length, daysSince: status.daysSince, lastBackupAt: status.lastBackupAt }, hub.summary.files.managed));
  const folders = $derived(status?.destinations.filter((d) => d.destination.kind === 'folder') ?? []);
  const cloudDest = $derived(CLOUD_FEATURE ? (status?.destinations.find((d) => d.destination.kind === 'cloud') ?? null) : null);
  const adding = $derived(backup.adding);

  let open = $state<string | null>(null);
  let removing = $state<string | null>(null);
  let problem = $state<string | null>(null);
  let path = $state('');

  const bar = (d: DestinationStatus) => (d.running?.filesTotal ? { value: d.running.bytesDone, max: d.running.bytesTotal } : null);
  const toCloudCard = () => document.getElementById('hub-cloud')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  async function remove(id: string) {
    problem = await backup.removeDestination(id);
    removing = null;
    if (!problem) open = null;
  }
</script>

<HubCard
  tone="backups"
  title="Backups"
  why={CLOUD_FEATURE ? 'Booth backs up your library to another drive or to Booth Cloud, and nudges you when the backup falls behind.' : 'Booth backs up your library to another drive and nudges you when the backup falls behind.'}
  badge={flag ? '!' : null}
>
  <ul>
    {#if !status}
      <li class="muted">Loading…</li>
    {:else}
      {#if folders.length === 0 && !cloudDest}
        <HubRow mark="needs" text="No backups set up yet" small="Pick a folder on another drive: an external disk, a NAS, or a folder your cloud storage syncs.">
          {#snippet action()}<button class="hub-btn primary" disabled={adding.busy} onclick={() => backup.chooseAndAdd()}>{adding.busy ? 'Choosing…' : 'Choose a folder…'}</button>{/snippet}
        </HubRow>
      {/if}
      {#each folders as d (d.destination.id)}
        <HubRow mark={backupMark(d)} text={destinationLabel(d.destination.path)} small={backupLine(d, backup.progress(d))} progress={bar(d)}>
          {#snippet action()}
            {#if d.running}
              <button class="hub-btn" onclick={() => backup.stop()}>Stop</button>
            {:else}
              <button class="hub-btn" disabled={!d.destination.online || !!status?.running} onclick={() => void backup.start({ destinationId: d.destination.id })}>Back up now</button>
            {/if}
            <button class="hub-gear" aria-label="More about {destinationLabel(d.destination.path)}" aria-expanded={open === d.destination.id} onclick={() => { open = open === d.destination.id ? null : d.destination.id; removing = null; }}>⋯</button>
          {/snippet}
        </HubRow>
        {#if open === d.destination.id}
          <li class="more">
            <div class="path" title={d.destination.path}>{d.destination.path}</div>
            {#each backupDetails(d) as line (line)}<p>{line}</p>{/each}
            {#if removing === d.destination.id}
              <p>Booth stops backing up here. The backup stays in the folder; add the folder again to pick it back up.</p>
              <div class="acts"><button class="btn" onclick={() => remove(d.destination.id)}>Remove</button><button class="link" onclick={() => (removing = null)}>cancel</button></div>
            {:else}
              <div class="acts">
                {#if d.lastBackupAt && d.destination.online && !d.running}
                  <button class="btn" disabled={!!status?.running} title="Re-read every copy and replace any that no longer match what was backed up" onclick={() => void backup.start({ destinationId: d.destination.id, verify: true })}>Verify backup</button>
                {/if}
                <button class="link" onclick={() => (removing = d.destination.id)}>remove</button>
              </div>
            {/if}
            {#if problem}<p class="problem">{problem}</p>{/if}
          </li>
        {/if}
      {/each}
      {#if CLOUD_FEATURE}
        {#if cloudDest}
          <HubRow mark={backupMark(cloudDest)} text="Booth Cloud" small={backupLine(cloudDest, backup.progress(cloudDest))} progress={bar(cloudDest)} onClick={toCloudCard} />
        {:else}
          <HubRow mark="later" text="Booth Cloud" small="An encrypted copy of your whole library. Set it up in the Booth Cloud card." onClick={toCloudCard} />
        {/if}
      {/if}
      {#if folders.length || cloudDest}
        <HubRow mark="add" text="Add a backup folder" dim>
          {#snippet action()}<button class="hub-btn" disabled={adding.busy} onclick={() => backup.chooseAndAdd()}>{adding.busy ? 'Choosing…' : 'Choose a folder…'}</button>{/snippet}
        </HubRow>
      {/if}
      {#if adding.typing || adding.problem}
        <li class="more">
          {#if adding.typing}
            <form onsubmit={(e) => { e.preventDefault(); if (path.trim()) void backup.addTyped(path.trim()).then(() => { if (!backup.adding.problem) path = ''; }); }}>
              <label class="visually-hidden" for="backup-path">Backup folder</label>
              <input id="backup-path" bind:value={path} placeholder="/Volumes/Backup" spellcheck="false" autocomplete="off" disabled={adding.busy} />
              <button class="btn" type="submit" disabled={!path.trim() || adding.busy}>Add</button>
              <button class="link" type="button" onclick={() => (backup.adding = { busy: false, typing: false, problem: null })}>cancel</button>
            </form>
          {/if}
          {#if adding.problem}<p class="problem">{adding.problem}</p>{/if}
        </li>
      {/if}
    {/if}
  </ul>
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; list-style: none; padding: 8px 0; }
  .more { list-style: none; padding: 0 0 10px 30px; border-bottom: 1px solid var(--border); font-size: 12px; }
  .more p { margin: 0 0 6px; color: var(--text-muted); line-height: 1.5; }
  .path { color: var(--text-subtle); margin-bottom: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acts { display: flex; gap: 12px; align-items: center; }
  .btn {
    border: 1px solid var(--border); border-radius: 4px; padding: 3px 9px; font: inherit; font-size: 12px;
    color: var(--text); background: var(--bg-raised); cursor: pointer; white-space: nowrap;
  }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .problem { color: var(--danger) !important; }
  form { display: flex; gap: 8px; align-items: center; padding-top: 2px; }
  input {
    flex: 1; min-width: 0; height: 26px; padding: 0 8px;
    background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: 4px; font-size: 12px;
  }
  .visually-hidden {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
</style>
