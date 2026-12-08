<script lang="ts">
  /**
   * Backups, above the local source's sync history: each backup folder and
   * Booth Cloud, its last backup and what isn't in it, a run in progress, and
   * adding another. Turning Booth Cloud on shows new recovery codes once.
   */
  import { onMount, untrack } from 'svelte';
  import { backupProgress, formatRemaining, type ProgressSample } from '$lib/backupEta';
  import { backup, destinationLabel, formatBytes, type DestinationStatus } from '$lib/stores/backup.svelte';
  import { chooseFolder } from '$lib/pickFolder';
  import RecoveryCodes from './RecoveryCodes.svelte';

  /** In the hub's Backups card, which has its own title and edge. */
  let { inCard = false }: { inCard?: boolean } = $props();

  let path = $state('');
  let busy = $state(false);
  let problem = $state<string | null>(null);
  let typing = $state(false);
  let removing = $state<string | null>(null);
  /** A run just asked for: a destination id, or 'all'. Shown as working even when the run is over in a blink. */
  let pending = $state<{ id: string; verify: boolean | 'all' } | null>(null);

  async function run(id: string | null, verify: boolean | 'all' = false) {
    pending = { id: id ?? 'all', verify };
    const t0 = Date.now();
    await backup.start({ destinationId: id ?? undefined, verify });
    await new Promise((r) => setTimeout(r, Math.max(0, 900 - (Date.now() - t0))));
    await backup.load();
    pending = null;
  }
  // Booth Cloud: turning on (codes shown once), the paused state's code field, turning off.
  let cloudCodes = $state<string[] | null>(null);
  let cloudBusy = $state(false);
  let cloudProblem = $state<string | null>(null);
  let askCode = $state(false);
  let code = $state('');
  async function enableCloud(withCode?: string) {
    cloudBusy = true;
    cloudProblem = null;
    const r = await backup.enableCloud(withCode);
    cloudBusy = false;
    if (r.needsCode) { askCode = true; return; }
    if (r.error) { cloudProblem = r.error; return; }
    askCode = false;
    code = '';
    if (r.codes) cloudCodes = r.codes;
  }
  let restoreBusy = $state(false);
  async function restoreMissing() {
    restoreBusy = true;
    cloudProblem = await backup.restoreMissing();
    restoreBusy = false;
  }
  async function disableCloud() {
    removing = null;
    cloudProblem = await backup.disableCloud();
  }
  const cloudHost = (url: string) => { try { return new URL(url).host; } catch { return url; } };

  const isPending = (id: string) => !!pending && (pending.id === id || pending.id === 'all');

  const s = $derived(backup.status);
  const dests = $derived(s?.destinations ?? []);
  const connected = $derived(dests.filter((d) => d.destination.online));
  const hasCloud = $derived(dests.some((d) => d.destination.kind === 'cloud'));

  // Bytes copied, sampled at each poll while a backup runs: how far through, and roughly how long is left.
  let samples = $state<Record<string, ProgressSample[]>>({});
  const runKey = (d: DestinationStatus) => `${d.destination.id}:${d.running?.startedAt}`;
  $effect(() => {
    const now = Date.now();
    for (const d of dests) {
      if (!d.running?.filesTotal) continue;
      const key = runKey(d);
      const bytes = d.running.bytesDone;
      untrack(() => { samples[key] = [...(samples[key] ?? []).filter((x) => x.at > now - 120_000), { at: now, bytes }]; });
    }
  });
  function progressLine(d: DestinationStatus): string {
    if (!d.running) return '';
    const p = backupProgress(samples[runKey(d)] ?? [{ at: Date.now(), bytes: d.running.bytesDone }], d.running.bytesTotal);
    return `${p.percent}%${p.remainingMs !== null ? ` · ${formatRemaining(p.remainingMs)}` : ''}`;
  }
  const n = (x: number) => x.toLocaleString();

  async function add(given = path.trim()) {
    busy = true;
    problem = await backup.addDestination(given);
    busy = false;
    if (!problem) { typing = false; path = ''; }
  }

  async function pick() {
    busy = true;
    problem = null;
    const r = await chooseFolder('Choose a folder for a Booth backup', '/Volumes');
    busy = false;
    if (r.error) { problem = r.error; typing = true; return; }
    if (r.path) await add(r.path);
  }

  async function remove(id: string) {
    problem = await backup.removeDestination(id);
    removing = null;
  }

  function when(iso: string): string {
    const ms = Date.now() - Date.parse(iso);
    const mins = Math.floor(ms / 60_000);
    if (mins < 2) return 'just now';
    if (mins < 60) return `${mins} minutes ago`;
    const days = Math.floor(ms / 86_400_000);
    return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  }

  /** What the last finished run did, so a quick run still visibly happened. */
  function lastResult(d: DestinationStatus): string | null {
    const r = d.lastRun;
    if (!r || r.state !== 'done' || !r.finishedAt) return null;
    if (d.destination.kind === 'cloud' && r.verify) {
      return `Check finished ${when(r.finishedAt)}: ${n(r.checked)} file${r.checked === 1 ? '' : 's'} downloaded and matched what was backed up${r.failed ? `; ${n(r.failed)} didn’t` : ''}.`;
    }
    if (d.destination.kind === 'cloud') {
      return `Backup finished ${when(r.finishedAt)}: ${r.copied ? `uploaded ${n(r.copied)} file${r.copied === 1 ? '' : 's'} (${formatBytes(r.bytes)})` : 'nothing new to upload'}.`;
    }
    const parts = [];
    // A verify also copies what's new, so `copied` is new files plus damaged copies replaced.
    if (r.verify) parts.push(`${n(r.checked)} cop${r.checked === 1 ? 'y' : 'ies'} intact${r.copied ? `, ${n(r.copied)} copied fresh (new, or no longer matching)` : ''}`);
    else if (r.copied) parts.push(`copied ${n(r.copied)} file${r.copied === 1 ? '' : 's'}`);
    if (r.moved) parts.push(`moved ${n(r.moved)} into the new folder layout`);
    if (!parts.length) parts.push('nothing new to copy');
    return `${r.verify ? 'Verify' : 'Backup'} finished ${when(r.finishedAt)}: ${parts.join('; ')}.`;
  }

  // Keep "just now" honest without a reload.
  let tick = $state(0);
  onMount(() => { const t = setInterval(() => tick++, 30_000); return () => clearInterval(t); });

  function summary(d: DestinationStatus): string {
    const last = d.lastBackupAt ? `Last backup ${when(d.lastBackupAt)}.` : d.filesHeld ? 'A backup was started but hasn’t finished.' : 'No backup yet.';
    if (d.releasesNotBackedUp) return `${last} ${n(d.releasesNotBackedUp)} release${d.releasesNotBackedUp === 1 ? '' : 's'} not in it (${formatBytes(d.bytesToCopy)} to ${d.destination.kind === 'cloud' ? 'upload' : 'copy'}).`;
    return d.lastBackupAt ? `${last} Everything is in it.` : last;
  }

  onMount(() => { void backup.load(); });
</script>

<section class="backup" class:in-card={inCard}>
  {#if !inCard || s?.running || connected.length > 1}
  <div class="line">{#if !inCard}<span class="label">backups</span>{/if}
    {#if connected.length > 1 && !s?.running}<button class="link right" disabled={!!pending} onclick={() => run(null)}>back up all</button>{/if}
    {#if s?.running}<button class="link right" onclick={() => backup.stop()}>stop</button>{/if}
  </div>
  {/if}

  {#if cloudCodes}
    <RecoveryCodes codes={cloudCodes} note="These codes are now the only way to get your backup back if this Mac is lost. Keep them somewhere safe: Booth doesn’t keep a copy." onDone={() => (cloudCodes = null)} />
  {/if}

  {#if s && !dests.length}
    <p>Pick a folder on another drive (an external disk, a NAS, or a folder your cloud storage syncs). Booth copies your music and its database there, checks each copy, and keeps track of what isn’t backed up yet. It adds and updates copies and never removes your music from that folder; it keeps the newest 10 database snapshots. You can add more than one.</p>
  {/if}

  {#each dests as d (d.destination.id)}
    <div class="dest">
      <div class="line">
        {#if d.destination.kind === 'cloud'}
          <span class="name" title={d.destination.path}>Booth Cloud</span>
          <span class="path">{cloudHost(d.destination.path)} · encrypted on this Mac</span>
        {:else}
          <span class="name" title={d.destination.path}>{destinationLabel(d.destination.path)}</span>
          <span class="path">{d.destination.path}</span>
        {/if}
        {#if d.destination.sameDisk}<span class="tag" title="It won’t help if the disk your music is on fails.">same disk as your music</span>{/if}
      </div>
      {#if d.running}
        <div class="muted"><span class="spinner" aria-hidden="true"></span>{#if d.running.filesTotal}Backing up… {progressLine(d)} <span class="sub">({n(d.running.filesDone)} of {n(d.running.filesTotal)} files · {formatBytes(d.running.bytesDone)} of {formatBytes(d.running.bytesTotal)})</span>{:else}Looking at what needs copying…{/if}</div>
        <progress max={d.running.bytesTotal || 1} value={d.running.bytesDone}></progress>
      {:else if d.destination.kind === 'cloud' && d.destination.needsCode}
        <p class="warn" data-testid="cloud-paused">Enter a recovery code to keep backing up.</p>
        <form onsubmit={(e) => { e.preventDefault(); if (code.trim()) void enableCloud(code.trim()); }}>
          <label class="visually-hidden" for="cloud-code">Recovery code</label>
          <input id="cloud-code" bind:value={code} placeholder="XXXX-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off" disabled={cloudBusy} />
          <button class="button secondary" type="submit" disabled={!code.trim() || cloudBusy}>{cloudBusy ? 'Checking…' : 'Continue'}</button>
        </form>
      {:else if d.destination.kind === 'cloud' && !d.destination.online}
        <div class="muted">{d.destination.problem ?? 'Booth Cloud can’t be reached.'}{#if d.lastBackupAt} Last backup {when(d.lastBackupAt)}.{/if}</div>
      {:else if !d.destination.online}
        <div class="muted">Not connected{#if d.lastBackupAt}; last backup {when(d.lastBackupAt)}{/if}. Connect it to back up or check it.</div>
      {:else}
        {#key tick}<div class="muted">{summary(d)}</div>
        {#if lastResult(d)}<div class="muted">{lastResult(d)}</div>{/if}{/key}
        {#if d.lastRun && d.lastRun.state !== 'done'}
          <p class="warn">{d.lastRun.state === 'stopped' ? 'The last backup was stopped part-way; backing up again carries on from there.' : d.lastRun.error ?? 'The last backup failed.'}</p>
        {:else if d.lastRun?.failed}
          <p class="warn">{n(d.lastRun.failed)} file{d.lastRun.failed === 1 ? '' : 's'} couldn’t be copied last time; they’ll be tried again.</p>
        {/if}
      {/if}
      {#if d.destination.kind === 'cloud' && s?.restore}
        {@const rs = s.restore}
        {#if rs.last?.state === 'running'}
          <div class="muted" data-testid="restore-running"><span class="spinner" aria-hidden="true"></span>Getting files back from Booth Cloud… <span class="sub">({n(rs.last.filesDone)} of {n(rs.last.filesTotal)} files · {formatBytes(rs.last.bytesDone)} of {formatBytes(rs.last.bytesTotal)})</span></div>
          <progress max={rs.last.bytesTotal || 1} value={rs.last.bytesDone}></progress>
        {:else}
          {#if rs.last?.finishedAt && Date.now() - Date.parse(rs.last.finishedAt) < 86_400_000}
            <div class="muted" data-testid="restore-result">{rs.last.state === 'stopped' ? 'Getting files back was stopped part-way; starting again carries on.' : rs.last.error ? rs.last.error : `Got ${n(rs.last.restored)} file${rs.last.restored === 1 ? '' : 's'} back from Booth Cloud.`}{#if rs.last.failed} {n(rs.last.failed)} couldn’t be restored.{/if}</div>
          {/if}
          {#if rs.missing.files && !s.running}
            <div class="row" data-testid="restore-missing">
              <span class="warn">{n(rs.missing.files)} file{rs.missing.files === 1 ? ' is' : 's are'} missing ({formatBytes(rs.missing.bytes)}).</span>
              <button class="button secondary" disabled={restoreBusy} onclick={restoreMissing}>Get them back from Booth Cloud</button>
            </div>
          {/if}
        {/if}
      {/if}
      {#if removing === d.destination.id && d.destination.kind === 'cloud'}
        <div class="row confirm">Booth stops backing up to Booth Cloud. What’s there stays for 90 days; turning it back on within that time carries on from there.
          <button class="button secondary" onclick={disableCloud}>Turn off</button>
          <button class="link" onclick={() => (removing = null)}>cancel</button></div>
      {:else if removing === d.destination.id}
        <div class="row confirm">Booth stops backing up here. The backup stays in the folder; add the folder again to pick it back up.
          <button class="button secondary" onclick={() => remove(d.destination.id)}>Remove</button>
          <button class="link" onclick={() => (removing = null)}>cancel</button></div>
      {:else if !d.running}
        <div class="row">
          {#if isPending(d.destination.id) && d.destination.online}
            <span class="working" role="status"><span class="spinner" aria-hidden="true"></span>{pending?.verify ? 'Verifying backup…' : 'Backing up…'}</span>
          {:else if d.destination.online && !s?.running}
            <button class="button secondary" disabled={!!pending} onclick={() => run(d.destination.id)}>Back up now</button>
            {#if d.lastBackupAt && d.destination.kind === 'folder'}<button class="link" disabled={!!pending} title="Re-read every copy and replace any that no longer match what was backed up" onclick={() => run(d.destination.id, true)}>verify backup</button>{/if}
            {#if d.lastBackupAt && d.destination.kind === 'cloud'}
              <button class="link" disabled={!!pending} title="Download this week’s share of the backup and check each file against what was backed up; nothing is placed" onclick={() => run(d.destination.id, true)}>check a sample</button>
              <button class="link" disabled={!!pending} title="Download every file in the backup and check it" onclick={() => run(d.destination.id, 'all')}>check everything</button>
            {/if}
          {/if}
          <button class="link right" onclick={() => (removing = d.destination.id)}>{d.destination.kind === 'cloud' ? 'turn off' : 'remove'}</button>
        </div>
      {/if}
    </div>
  {/each}

  {#if s?.cloud?.connected && !hasCloud}
    <div class="dest cloud-offer">
      {#if askCode}
        <p>This Booth Cloud already holds a backup made with a key this Mac doesn’t have. Enter one of its recovery codes to carry on with it.</p>
        <form onsubmit={(e) => { e.preventDefault(); if (code.trim()) void enableCloud(code.trim()); }}>
          <label class="visually-hidden" for="cloud-code-on">Recovery code</label>
          <input id="cloud-code-on" bind:value={code} placeholder="XXXX-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off" disabled={cloudBusy} />
          <button class="button secondary" type="submit" disabled={!code.trim() || cloudBusy}>{cloudBusy ? 'Checking…' : 'Continue'}</button>
          <button class="link" type="button" onclick={() => (askCode = false)}>cancel</button>
        </form>
      {:else}
        <p>Booth Cloud can keep a copy of your whole library too, encrypted on this Mac before it leaves. Each recording is uploaded once; retagging never uploads the audio again. Turning it on makes new recovery codes. If this Mac and every code are lost, the backup can’t be read.</p>
        <div class="row"><button class="button secondary" disabled={cloudBusy} onclick={() => enableCloud()}>{cloudBusy ? 'Turning on…' : 'Back up to Booth Cloud'}</button></div>
      {/if}
    </div>
  {/if}
  {#if cloudProblem}<p class="problem">{cloudProblem}</p>{/if}

  {#if s}
    {#if typing}
      <form onsubmit={(e) => { e.preventDefault(); if (path.trim()) void add(); }}>
        <label class="visually-hidden" for="backup-path">Backup folder</label>
        <input id="backup-path" bind:value={path} placeholder="/Volumes/Backup" spellcheck="false" autocomplete="off" disabled={busy} />
        <button class="button secondary" type="submit" disabled={!path.trim() || busy}>Add</button>
        <button class="link" type="button" onclick={() => (typing = false)}>use the chooser</button>
      </form>
    {:else}
      <div class="row">
        <button class="button secondary" disabled={busy} onclick={pick}>{busy ? 'Choosing…' : dests.length ? 'Add another backup…' : 'Choose a backup folder…'}</button>
        <button class="link" type="button" onclick={() => (typing = true)}>type a path</button>
      </div>
    {/if}
    {#if problem}<p class="problem">{problem}</p>{/if}
  {/if}
</section>

<style>
  .backup { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
  .backup.in-card { margin-bottom: 0; padding-bottom: 8px; }
  .line { line-height: 1.6; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .name { color: var(--text); font-weight: 600; }
  .path { color: var(--text-subtle); font-size: 11px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 60%; }
  .tag { font-size: 10px; color: var(--warn, #d69a2c); border: 1px solid currentColor; border-radius: 3px; padding: 0 4px; }
  .dest { padding: 8px 0; border-top: 1px solid var(--border); }
  .dest:first-of-type { border-top: 0; }
  .right { margin-left: auto; }
  .working { display: inline-flex; align-items: center; height: 28px; color: var(--text-muted); font-size: 12px; }
  .spinner {
    display: inline-block; width: 10px; height: 10px; margin-right: 6px; vertical-align: -1px;
    border: 1.5px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
  .confirm { color: var(--text-muted); font-size: 12px; flex-wrap: wrap; }
  .muted { color: var(--text-subtle); display: block; }
  .sub { font-size: 12px; font-variant-numeric: tabular-nums; }
  p { margin: 0 0 8px; line-height: 1.5; color: var(--text-muted); }
  .warn { color: var(--warn, #d69a2c); font-size: 12px; margin-top: 6px; }
  .problem { color: var(--danger); margin-top: 8px; }
  progress { width: 100%; height: 6px; margin: 4px 0 8px; }
  .row { display: flex; gap: 12px; align-items: center; margin-top: 6px; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  form { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  input {
    flex: 1; min-width: 0; height: 28px; padding: 0 10px;
    background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: var(--radius); font-size: 12px;
  }
  .button {
    display: inline-flex; align-items: center; height: 28px; padding: 0 12px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .visually-hidden {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
</style>
