<script lang="ts">
  /**
   * Every backup location as a row, folder or drive icon first: how current,
   * and one action that says what it would do (Back up 12 releases), or
   * "Nothing new to copy" with a Verify icon. Remove confirms in place. Nothing
   * folds away (BOO-244). Adding a location is the last row. Booth Cloud is
   * one line that points at its own card (BOO-236, BOO-237).
   */
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup, destinationLabel, type DestinationStatus } from '$lib/stores/backup.svelte';
  import { backupNeedsYou } from '$lib/hub';
  import { backupLine, backupMark, backupPlace, folderLine, folderNotes } from '$lib/backupRow';
  import { CLOUD_FEATURE } from '$lib/cloudFeature';

  const status = $derived(backup.status);
  const flag = $derived(status !== null && hub.summary !== null && backupNeedsYou({ destinations: status.destinations.length, daysSince: status.daysSince, lastBackupAt: status.lastBackupAt }, hub.summary.files.managed));
  const folders = $derived(status?.destinations.filter((d) => d.destination.kind === 'folder') ?? []);
  const cloudDest = $derived(CLOUD_FEATURE ? (status?.destinations.find((d) => d.destination.kind === 'cloud') ?? null) : null);
  const adding = $derived(backup.adding);

  let removing = $state<string | null>(null);
  let problem = $state<string | null>(null);
  let path = $state('');

  const s = (x: number, one: string) => `${x.toLocaleString()} ${x === 1 ? one : `${one}s`}`;
  const bar = (d: DestinationStatus) => (d.running?.filesTotal ? { value: d.running.bytesDone, max: d.running.bytesTotal } : null);
  const toCloudCard = () => document.getElementById('hub-cloud')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  async function remove(id: string) {
    problem = await backup.removeDestination(id);
    if (!problem) removing = null;
  }
</script>

<HubCard
  tone="backups"
  title="Backups"
  why={CLOUD_FEATURE ? 'Booth backs up your library to another drive or to Booth Cloud and nudges you when the backup falls behind.' : 'Booth backs up your library to another drive and nudges you when the backup falls behind.'}
  badge={flag ? '!' : null}
>
  <ul>
    {#if !status}
      <li class="muted">Loading…</li>
    {:else}
      {#if folders.length === 0 && !cloudDest}
        <HubRow mark="needs" text="No backups set up yet" small="Another drive, or a folder on one: an external disk, a NAS, or a folder your cloud storage syncs.">
          {#snippet action()}<button class="hub-btn primary" disabled={adding.busy} onclick={() => backup.chooseAndAdd()}>{adding.busy ? 'Choosing…' : 'Choose a location…'}</button>{/snippet}
        </HubRow>
      {/if}
      {#each folders as d (d.destination.id)}
        {@const label = destinationLabel(d.destination.path)}
        {@const confirming = removing === d.destination.id}
        <HubRow
          mark={backupMark(d)}
          place={backupPlace(d)}
          text={label}
          tip={d.destination.path}
          small={confirming ? 'Stop backing up here? The backup stays put; add it again to pick it back up.' : folderLine(d, backup.progress(d))}
          progress={bar(d)}
          note={confirming ? null : folderNotes(d).join(' ') || null}
        >
          {#snippet action()}
            {#if confirming}
              <button class="hub-btn" onclick={() => remove(d.destination.id)}>Remove</button>
              <button class="hub-btn" onclick={() => (removing = null)}>Cancel</button>
            {:else if d.running}
              <button class="hub-btn" onclick={() => backup.stop()}>Stop</button>
            {:else}
              {#if d.releasesNotBackedUp || !d.lastBackupAt}
                <button class="hub-btn" disabled={!d.destination.online || !!status?.running} onclick={() => void backup.start({ destinationId: d.destination.id })}>{d.releasesNotBackedUp ? `Back up ${s(d.releasesNotBackedUp, 'release')}` : 'Back up now'}</button>
              {:else}
                <span class="hub-when">Nothing new to copy</span>
                {#if d.destination.online}
                  <button class="hub-gear" disabled={!!status?.running} aria-label="Verify {label}" title="Verify: re-read every copy and replace any that no longer match" onclick={() => void backup.start({ destinationId: d.destination.id, verify: true })}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="m9 12 2 2 4-4" /></svg>
                  </button>
                {/if}
              {/if}
              <button class="hub-gear" aria-label="Remove {label}" title="Remove this backup" onclick={() => { removing = d.destination.id; problem = null; }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
              </button>
            {/if}
          {/snippet}
        </HubRow>
        {#if problem && confirming}<li class="more"><p class="problem">{problem}</p></li>{/if}
      {/each}
      {#if CLOUD_FEATURE}
        {#if cloudDest}
          <HubRow mark={backupMark(cloudDest)} place="cloud" text="Booth Cloud" small={backupLine(cloudDest, backup.progress(cloudDest))} progress={bar(cloudDest)} onClick={toCloudCard} />
        {:else}
          <HubRow mark="later" place="cloud" text="Booth Cloud" small="An encrypted copy of your whole library. Set it up in the Booth Cloud card." onClick={toCloudCard} />
        {/if}
      {/if}
      {#if folders.length || cloudDest}
        <HubRow mark="add" text="Add a backup" dim>
          {#snippet action()}<button class="hub-btn" disabled={adding.busy} onclick={() => backup.chooseAndAdd()}>{adding.busy ? 'Choosing…' : 'Choose a location…'}</button>{/snippet}
        </HubRow>
      {/if}
      {#if adding.typing || adding.problem}
        <li class="more">
          {#if adding.typing}
            <form onsubmit={(e) => { e.preventDefault(); if (path.trim()) void backup.addTyped(path.trim()).then(() => { if (!backup.adding.problem) path = ''; }); }}>
              <label class="visually-hidden" for="backup-path">Backup location</label>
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
