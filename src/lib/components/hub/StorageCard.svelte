<script lang="ts">
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup, formatBytes } from '$lib/stores/backup.svelte';
  import { filesHidden, filesSteps, playersName, type StepKey } from '$lib/hub';
  import { chooseFolder } from '$lib/pickFolder';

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
    'Booth keeps its own copies of your music here, with notes, stars and other details written into the files themselves.'
      + (players ? ' Your other music apps can then be pointed at those copies.' : ''),
  );

  const storage = $derived(hub.summary?.storage ?? null);
  const folderSmall = $derived.by(() => {
    if (!storage) return null;
    if (!storage.hasFiles) return 'Empty for now';
    const what = `${storage.releases.toLocaleString()} ${storage.releases === 1 ? 'release' : 'releases'} · ${formatBytes(storage.bytes)}`;
    return `${what}. Booth can’t move a library yet.`;
  });
  // Moving over waits for a library to move over, and goes once everything that can be done is done
  // (the "Coming later" step doesn't count).
  const moving = $derived(!!files && !!hub.summary?.hasLibrary && !filesHidden(files, !!players));
  // Managing files starts after a backup exists, or when Booth already manages files (an older install).
  // Until the backup status is in, it stays closed rather than flash open.
  const manageWaits = $derived(
    !!files && !(files.managed > 0 || files.handedOver > 0 || files.keptOriginals > 0)
      && !((backup.status?.destinations.length ?? 0) > 0),
  );
  const WAIT_NOTE = 'After you set up a backup';

  let busy = $state(false);
  let problem = $state<string | null>(null);

  async function change() {
    busy = true;
    problem = null;
    try {
      const r = await chooseFolder('Choose where Booth keeps the files it manages', storage?.path ?? '~/Music');
      if (r.error) { problem = r.error; return; }
      if (!r.path) return;
      const res = await fetch('/api/takeover/folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: r.path }) });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { problem = body.error ?? 'That folder won’t do.'; return; }
      await hub.load();
    } catch {
      problem = 'Couldn’t reach Booth.';
    } finally {
      busy = false;
    }
  }
</script>

<HubCard
  tone="storage"
  title="Storage"
  {why}
>
  {#if storage}
    <ul class="place">
      <HubRow mark="folder" text={storage.path} tip={storage.path} small={folderSmall}>
        {#snippet action()}
          <button class="hub-btn" onclick={() => void hub.reveal(storage.path)}>Show in Finder</button>
          <button class="hub-btn" disabled={busy || storage.hasFiles} title={storage.hasFiles ? 'Booth can’t move a library yet.' : undefined} onclick={change}>{busy ? 'Choosing…' : 'Change…'}</button>
        {/snippet}
      </HubRow>
    </ul>
    {#if problem}<p class="problem">{problem}</p>{/if}
  {/if}
  {#if moving && files}
    <h3>Moving over</h3>
    <ul>
      {#each steps as s (s.key)}
        <HubRow
          mark={s.mark === 'done' ? 'done' : s.mark === 'current' ? 'current' : 'later'}
          text={titles[s.key]}
          small={s.key === 'manage' && manageWaits ? WAIT_NOTE : s.note}
          dim={s.locked}
          highlight={s.mark === 'current'}
          progress={s.key === 'manage' && files.managed > 0 ? { value: files.managed, max: files.releases } : null}
        >
          {#snippet action()}
            {#if s.key === 'backup'}
              <button class="hub-btn primary" disabled={backup.adding.busy} onclick={() => backup.chooseAndAdd()}>{backup.adding.busy ? 'Choosing…' : 'Set up a backup'}</button>
            {:else if s.key === 'manage' && s.mark !== 'done'}
              <button class="hub-btn {s.mark === 'current' && !manageWaits ? 'primary' : ''}" disabled={manageWaits} onclick={() => hub.open('takeover')}>Manage more</button>
            {/if}
          {/snippet}
        </HubRow>
      {/each}
    </ul>
  {/if}
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  h3 { margin: 14px 0 2px; font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); }
  .problem { margin: 6px 0 0; font-size: 12.5px; color: var(--danger); line-height: 1.5; }
</style>
