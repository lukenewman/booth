<script lang="ts">
  /**
   * Booth Cloud on Your library (BOO-237): connecting this Mac or restoring
   * onto it; once connected, how syncing is going, the library backup (turn
   * on, progress, checks, getting files back, turn off), phones, recovery
   * codes and disconnecting. Recovery codes live in this component's state
   * until "I've saved them" and are never logged or stored. Mounted only in
   * builds with Booth Cloud (CLOUD_FEATURE).
   */
  import { onMount } from 'svelte';
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import RecoveryCodes from '../RecoveryCodes.svelte';
  import RestoreFlow from '../RestoreFlow.svelte';
  import { agoText, countdownText, syncProblem } from '$lib/cloudPanel';
  import { backup, formatBytes } from '$lib/stores/backup.svelte';
  import { backupDetails, backupLine, backupMark } from '$lib/backupRow';

  interface Status {
    configured: boolean;
    url: string | null;
    detached?: boolean;
    lastOkAt: string | null;
    lastError: string | null;
    outbox: number;
    cloud: { snapshotAt: string | null } | null;
    desktopMigration: string | null;
    cloudMigration: string | null;
    recovery: { left: number; withKey: number } | null;
  }
  interface Device { id: string; kind: 'desktop' | 'phone'; name: string; lastSeenAt: string | null; thisMac: boolean }
  interface Pairing { code: string; expiresAt: string; pairUrl: string; svg: string; phones: string[] }

  let status = $state<Status | null>(null);
  let devices = $state<Device[] | null>(null);
  let devicesProblem = $state<string | null>(null);
  let now = $state(Date.now());
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function loadStatus() {
    try {
      const res = await fetch('/api/cloud/status');
      if (res.ok) status = await res.json();
    } catch { /* keep the last */ }
  }
  async function loadDevices() {
    try {
      const res = await fetch('/api/cloud/devices');
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.devices)) {
        devices = data.devices;
        devicesProblem = null;
        const known = pairing?.phones;
        if (known && data.devices.some((d: Device) => d.kind === 'phone' && !known.includes(d.id))) pairing = null;
      } else devicesProblem = res.status === 502 ? 'Can’t reach Booth Cloud to list phones.' : 'Couldn’t list phones.';
    } catch { devicesProblem = 'Couldn’t list phones.'; }
  }
  /** Status every 10 seconds while connected; every 3 while a pairing code waits for a phone. */
  async function refresh() {
    if (timer) clearTimeout(timer);
    await loadStatus();
    if (status?.configured) await loadDevices();
    if (status?.configured) timer = setTimeout(() => void refresh(), pairing ? 3_000 : 10_000);
  }

  // What's open under a row: one at a time.
  type Open = 'connect' | 'restore' | 'backup' | 'pair' | 'disconnect' | null;
  let open = $state<Open>(null);
  const toggle = (o: Open) => (open = open === o ? null : o);

  // Codes from connecting, claiming this Mac, or turning the backup on.
  let codes = $state<{ list: string[]; note: string; warning: string | null } | null>(null);

  // Connecting.
  let address = $state('');
  let secret = $state('');
  let busy = $state(false);
  let problem = $state<string | null>(null);
  async function connect(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    problem = null;
    try {
      const res = await fetch('/api/cloud/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: address.trim(), setupSecret: secret }) });
      const data = await res.json().catch(() => null);
      if (!res.ok) { problem = connectProblem(res.status, data?.error); return; }
      secret = '';
      address = '';
      open = null;
      codes = { list: Array.isArray(data?.recoveryCodes) ? data.recoveryCodes.map((c: unknown) => String(c)) : [], note: 'Keep these somewhere safe. Each one gets you back in if you lose this Mac.', warning: typeof data?.warning === 'string' ? data.warning : null };
      await refresh();
      void backup.load();
    } catch { problem = 'Couldn’t reach Booth on this Mac.'; } finally { busy = false; }
  }
  function connectProblem(code: number, error: unknown): string {
    if (code === 400) return error === 'setup secret required' ? 'Enter the setup secret.' : 'That address doesn’t look right. It starts with https://';
    if (code === 403) return 'That setup secret isn’t right.';
    if (code === 409) return error === 'already_connected' ? 'This Mac is already connected to a Booth Cloud.' : 'That Booth Cloud already belongs to a Mac.';
    if (code === 429) return 'Too many tries. Wait a minute and try again.';
    if (code === 502) return error === 'unreachable' ? 'Can’t reach that address.' : 'That address didn’t answer like a Booth Cloud.';
    return 'Couldn’t connect.';
  }

  // "This is my Mac now", on a Mac restored from the cloud.
  let claiming = $state(false);
  let claimProblem = $state<string | null>(null);
  async function claimThisMac() {
    claiming = true;
    claimProblem = null;
    const res = await fetch('/api/cloud/this-mac', { method: 'POST' }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    claiming = false;
    if (!res?.ok) { claimProblem = res?.status === 502 || !res ? 'Can’t reach Booth Cloud.' : (data?.error ?? 'Something went wrong.'); return; }
    codes = { list: data.codes, note: 'Keep these somewhere safe. Each one gets you back in if you lose this Mac.', warning: null };
    await refresh();
  }

  // The library backup.
  const cloudDest = $derived(backup.status?.destinations.find((d) => d.destination.kind === 'cloud') ?? null);
  const running = $derived(!!backup.status?.running);
  const restoreState = $derived(backup.status?.restore ?? null);
  let backupBusy = $state(false);
  let backupProblem = $state<string | null>(null);
  let askCode = $state(false);
  let code = $state('');
  let turningOff = $state(false);
  async function turnOn(withCode?: string) {
    backupBusy = true;
    backupProblem = null;
    const r = await backup.enableCloud(withCode);
    backupBusy = false;
    if (r.needsCode) { askCode = true; open = 'backup'; return; }
    if (r.error) { backupProblem = r.error; return; }
    askCode = false;
    code = '';
    if (r.codes) codes = { list: r.codes, note: 'These codes are now the only way to get your backup back if this Mac is lost. Keep them somewhere safe: Booth doesn’t keep a copy.', warning: null };
  }
  async function turnOff() {
    turningOff = false;
    backupProblem = await backup.disableCloud();
    if (!backupProblem) open = null;
  }
  async function getMissing() {
    backupBusy = true;
    backupProblem = await backup.restoreMissing();
    backupBusy = false;
  }
  const bar = $derived(cloudDest?.running?.filesTotal ? { value: cloudDest.running.bytesDone, max: cloudDest.running.bytesTotal } : null);

  // Phones.
  let pairing = $state<Pairing | null>(null);
  let pairProblem = $state<string | null>(null);
  let removing = $state<string | null>(null);
  const phones = $derived(devices?.filter((d) => d.kind === 'phone') ?? []);
  const pairLeft = $derived(pairing ? Date.parse(pairing.expiresAt) - now : 0);
  async function addPhone() {
    pairProblem = null;
    open = 'pair';
    try {
      const res = await fetch('/api/cloud/pair', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.pairUrl !== 'string') { pairProblem = res.status === 502 ? 'Can’t reach Booth Cloud.' : 'Couldn’t make a pairing code.'; return; }
      // Loaded on demand: only adding a phone needs the QR-code library.
      const { default: QRCode } = await import('qrcode');
      const svg = await QRCode.toString(data.pairUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      pairing = { code: data.code, expiresAt: data.expiresAt, pairUrl: data.pairUrl, svg, phones: phones.map((d) => d.id) };
      now = Date.now();
      void refresh();
    } catch { pairProblem = 'Couldn’t make a pairing code.'; }
  }
  async function removePhone(id: string) {
    removing = null;
    const res = await fetch(`/api/cloud/devices?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null);
    devicesProblem = res?.ok ? null : 'Couldn’t remove that phone.';
    await loadDevices();
  }

  async function disconnect() {
    open = null;
    await fetch('/api/cloud/connect', { method: 'DELETE' }).catch(() => null);
    pairing = null;
    devices = null;
    await refresh();
    void backup.load();
  }

  const host = (url: string | null) => { try { return url ? new URL(url).host : ''; } catch { return url ?? ''; } };
  const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const problemText = $derived(status ? syncProblem(status) : null);
  const syncLine = $derived.by(() => {
    if (!status) return '';
    const parts = [status.lastOkAt ? `Synced ${agoText(status.lastOkAt, now)}` : 'Not synced yet'];
    if (status.cloud?.snapshotAt) parts.push(`snapshot ${agoText(status.cloud.snapshotAt, now)}`);
    if (status.outbox) parts.push(`${plural(status.outbox, 'edit', 'edits')} waiting to send`);
    return parts.join(' · ');
  });
  const badge = $derived(!!problemText || !!status?.detached || !!cloudDest?.destination.needsCode);

  onMount(() => {
    void refresh();
    const clock = setInterval(() => (now = Date.now()), 1000);
    return () => { clearInterval(clock); if (timer) clearTimeout(timer); };
  });
</script>

<HubCard tone="cloud" title="Booth Cloud" why="Your library on your phone, even with your Mac closed, and an encrypted copy of your whole library in case this Mac is lost." badge={badge ? '!' : null}>
  {#if codes}
    <RecoveryCodes codes={codes.list} note={codes.note} warning={codes.warning} onDone={() => (codes = null)} />
  {/if}
  <ul data-testid="cloud-card">
    {#if !status}
      <li class="muted">Loading…</li>
    {:else if !status.configured}
      <HubRow mark="add" text="Connect this Mac" small="Use your library from your phone while this Mac is closed.">
        {#snippet action()}<button class="hub-btn primary" aria-expanded={open === 'connect'} onclick={() => toggle('connect')}>Connect</button>{/snippet}
      </HubRow>
      {#if open === 'connect'}
        <li class="more">
          <form onsubmit={connect}>
            <label class="visually-hidden" for="cloud-address">Booth Cloud address</label>
            <input id="cloud-address" bind:value={address} placeholder="https://…" spellcheck="false" autocomplete="off" inputmode="url" disabled={busy} />
            <label class="visually-hidden" for="cloud-secret">Setup secret</label>
            <input id="cloud-secret" type="password" bind:value={secret} placeholder="Setup secret" autocomplete="off" disabled={busy} />
            <button class="btn" type="submit" disabled={!address.trim() || !secret || busy}>{busy ? 'Connecting…' : 'Connect'}</button>
          </form>
          {#if problem}<p class="problem">{problem}</p>{/if}
        </li>
      {/if}
      <HubRow mark="later" text="Restore your library from Booth Cloud" small="On a new Mac, with one of your recovery codes.">
        {#snippet action()}<button class="hub-btn" aria-expanded={open === 'restore'} onclick={() => toggle('restore')}>Restore…</button>{/snippet}
      </HubRow>
      {#if open === 'restore'}
        <li class="more"><RestoreFlow onConnected={() => void refresh()} /></li>
      {/if}
    {:else}
      {#if status.detached}
        <HubRow mark="needs" text="Restored from Booth Cloud, not syncing yet" small="Your other Mac will be signed out of Booth Cloud.">
          {#snippet action()}<button class="hub-btn primary" disabled={claiming} onclick={claimThisMac}>{claiming ? 'Confirming…' : 'This is my Mac now'}</button>{/snippet}
        </HubRow>
        <li class="more">
          {#if claimProblem}<p class="problem">{claimProblem}</p>{/if}
          <RestoreFlow connected />
        </li>
      {:else}
        <HubRow mark={problemText ? 'needs' : 'done'} text="Syncing with {host(status.url)}" small={problemText ?? syncLine} />

        <!-- The library backup. -->
        {#if cloudDest}
          <HubRow mark={backupMark(cloudDest)} text="Library backup" small={backupLine(cloudDest, backup.progress(cloudDest))} progress={bar} note={cloudDest.running?.filesTotal ? 'Fine to quit Booth or close the lid: it carries on where it left off.' : null}>
            {#snippet action()}
              {#if cloudDest.running}
                <button class="hub-btn" onclick={() => backup.stop()}>Stop</button>
              {:else if !cloudDest.destination.needsCode}
                <button class="hub-btn" disabled={!cloudDest.destination.online || running} onclick={() => void backup.start({ destinationId: cloudDest.destination.id })}>Back up now</button>
              {/if}
              <button class="hub-gear" aria-label="More about the library backup" aria-expanded={open === 'backup'} onclick={() => { toggle('backup'); turningOff = false; }}>⋯</button>
            {/snippet}
          </HubRow>
          {#if cloudDest.destination.needsCode || open === 'backup' || (restoreState?.missing.files && !running) || restoreState?.last?.state === 'running'}
            <li class="more">
              {#if cloudDest.destination.needsCode}
                <p>Enter one of your recovery codes to keep backing up.</p>
                <form onsubmit={(e) => { e.preventDefault(); if (code.trim()) void turnOn(code.trim()); }}>
                  <label class="visually-hidden" for="cloud-code">Recovery code</label>
                  <input id="cloud-code" bind:value={code} placeholder="XXXX-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off" disabled={backupBusy} />
                  <button class="btn" type="submit" disabled={!code.trim() || backupBusy}>{backupBusy ? 'Checking…' : 'Continue'}</button>
                </form>
              {/if}
              {#if restoreState?.last?.state === 'running'}
                <p>Getting files back from Booth Cloud… {restoreState.last.filesDone.toLocaleString()} of {restoreState.last.filesTotal.toLocaleString()} files · {formatBytes(restoreState.last.bytesDone)} of {formatBytes(restoreState.last.bytesTotal)}</p>
              {:else if restoreState?.missing.files && !running}
                <div class="acts">
                  <span class="warn">{plural(restoreState.missing.files, 'file is', 'files are')} missing ({formatBytes(restoreState.missing.bytes)}).</span>
                  <button class="btn" disabled={backupBusy} onclick={getMissing}>Get them back</button>
                </div>
              {/if}
              {#if open === 'backup'}
                {#each backupDetails(cloudDest) as line (line)}<p>{line}</p>{/each}
                {#if restoreState?.last?.finishedAt && restoreState.last.state !== 'running' && Date.now() - Date.parse(restoreState.last.finishedAt) < 86_400_000}
                  <p>{restoreState.last.state === 'stopped' ? 'Getting files back was stopped part-way; starting again carries on.' : restoreState.last.error ?? `Got ${plural(restoreState.last.restored, 'file', 'files')} back from Booth Cloud.`}{#if restoreState.last.failed} {restoreState.last.failed.toLocaleString()} couldn’t be restored.{/if}</p>
                {/if}
                {#if turningOff}
                  <p>Booth stops backing up to Booth Cloud. What’s there stays for 90 days; turning it back on within that time carries on from there.</p>
                  <div class="acts"><button class="btn" onclick={turnOff}>Turn off</button><button class="link" onclick={() => (turningOff = false)}>cancel</button></div>
                {:else}
                  <div class="acts">
                    {#if cloudDest.lastBackupAt && cloudDest.destination.online && !running}
                      <button class="btn" title="Download this week’s share of the backup and check each file against what was backed up; nothing is placed" onclick={() => void backup.start({ destinationId: cloudDest.destination.id, verify: true })}>Check a sample</button>
                      <button class="btn" title="Download every file in the backup and check it" onclick={() => void backup.start({ destinationId: cloudDest.destination.id, verify: 'all' })}>Check everything</button>
                    {/if}
                    <button class="link" onclick={() => (turningOff = true)}>turn off</button>
                  </div>
                {/if}
              {/if}
              {#if backupProblem}<p class="problem">{backupProblem}</p>{/if}
            </li>
          {/if}
        {:else}
          <HubRow mark="later" text="Library backup" small={backupProblem ?? 'An encrypted copy of your whole library. Each recording is uploaded once; retagging never uploads the audio again.'}>
            {#snippet action()}<button class="hub-btn" disabled={backupBusy} onclick={() => turnOn()}>{backupBusy ? 'Turning on…' : 'Turn on'}</button>{/snippet}
          </HubRow>
          {#if askCode}
            <li class="more">
              <p>This Booth Cloud already holds a backup made with a key this Mac doesn’t have. Enter one of its recovery codes to carry on with it.</p>
              <form onsubmit={(e) => { e.preventDefault(); if (code.trim()) void turnOn(code.trim()); }}>
                <label class="visually-hidden" for="cloud-code-on">Recovery code</label>
                <input id="cloud-code-on" bind:value={code} placeholder="XXXX-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off" disabled={backupBusy} />
                <button class="btn" type="submit" disabled={!code.trim() || backupBusy}>{backupBusy ? 'Checking…' : 'Continue'}</button>
                <button class="link" type="button" onclick={() => (askCode = false)}>cancel</button>
              </form>
            </li>
          {/if}
        {/if}
      {/if}

      <!-- Phones. -->
      {#each phones as d (d.id)}
        <HubRow mark="done" text={d.name} small={d.lastSeenAt ? `Phone · seen ${agoText(d.lastSeenAt, now)}` : 'Phone'}>
          {#snippet action()}
            {#if removing === d.id}
              <button class="hub-btn" onclick={() => removePhone(d.id)}>Sign out</button><button class="hub-btn" onclick={() => (removing = null)}>Cancel</button>
            {:else}
              <button class="hub-gear" aria-label="Remove {d.name}" title="Remove this phone" onclick={() => (removing = d.id)}>×</button>
            {/if}
          {/snippet}
        </HubRow>
      {/each}
      {#if !status.detached}
        <HubRow mark="add" text="Add a phone" dim={phones.length > 0}>
          {#snippet action()}<button class="hub-btn" onclick={addPhone}>{pairing ? 'New code' : 'Add'}</button>{/snippet}
        </HubRow>
        {#if open === 'pair' && (pairing || pairProblem)}
          <li class="more">
            {#if pairing && pairLeft > 0}
              <div class="pair" data-testid="cloud-pair">
                <div class="qr" role="img" aria-label="QR code for pairing a phone">{@html pairing.svg}</div>
                <div>
                  <p>Scan this with your phone’s camera within 5 minutes.</p>
                  <p class="sub">Code <code data-testid="cloud-pair-code">{pairing.code}</code> · {countdownText(pairLeft)} left</p>
                  <button class="link" onclick={() => { pairing = null; open = null; }}>done</button>
                </div>
              </div>
            {:else if pairing}
              <p>That code has expired. <button class="link" onclick={addPhone}>make a new one</button></p>
            {/if}
            {#if pairProblem}<p class="problem">{pairProblem}</p>{/if}
          </li>
        {/if}
        {#if devicesProblem}<li class="more"><p class="problem">{devicesProblem}</p></li>{/if}
      {/if}

      <!-- Recovery codes and leaving. -->
      {#if status.recovery}
        <HubRow mark={status.recovery.left ? 'done' : 'needs'} text="{plural(status.recovery.left, 'recovery code', 'recovery codes')} left" small="Each one gets you back in if this Mac is lost." />
      {/if}
    {/if}
  </ul>
  {#if status?.configured}
    {#if open === 'disconnect'}
      <div class="leave">
        <p>This Mac stops syncing with Booth Cloud. Edits waiting to send stay here for the next connection; phones keep what they last saw.</p>
        <div class="acts"><button class="btn" onclick={disconnect}>Disconnect</button><button class="link" onclick={() => (open = null)}>cancel</button></div>
      </div>
    {:else}
      <button class="link leave-link" onclick={() => (open = 'disconnect')}>disconnect this Mac</button>
    {/if}
  {/if}
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; list-style: none; padding: 8px 0; }
  .more { list-style: none; padding: 0 0 10px 30px; border-bottom: 1px solid var(--border); font-size: 12px; }
  .more p, .leave p { margin: 0 0 6px; color: var(--text-muted); line-height: 1.5; }
  .sub { font-variant-numeric: tabular-nums; }
  .acts { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .warn { color: var(--warn, #d69a2c); }
  .btn {
    border: 1px solid var(--border); border-radius: 4px; padding: 3px 9px; font: inherit; font-size: 12px;
    color: var(--text); background: var(--bg-raised); cursor: pointer; white-space: nowrap;
  }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .leave-link { margin-top: 8px; }
  .leave { margin-top: 8px; font-size: 12px; }
  .problem { color: var(--danger) !important; }
  form { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding-top: 2px; }
  input {
    flex: 1; min-width: 140px; height: 26px; padding: 0 8px;
    background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: 4px; font-size: 12px;
  }
  code { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); color: var(--text); letter-spacing: 0.04em; user-select: all; }
  .pair { display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap; }
  /* Dark on white whatever the theme: phone cameras read that most reliably. */
  .qr { width: 148px; height: 148px; flex: none; background: #fff; border-radius: 4px; padding: 6px; box-sizing: border-box; }
  .qr :global(svg) { display: block; width: 100%; height: 100%; }
  .visually-hidden {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
</style>
