<script lang="ts">
  /**
   * Booth Cloud, in Sources → Local: connecting this Mac, how syncing is
   * going, adding a phone with a QR code, the devices signed in, and
   * disconnecting. Desktop only. Recovery codes live in this component's
   * state until "I've saved them" and are never logged or stored.
   */
  import { onMount } from 'svelte';
  import { agoText, countdownText, syncProblem } from '$lib/cloudPanel';
  import RecoveryCodes from './RecoveryCodes.svelte';
  import RestoreFlow from './RestoreFlow.svelte';

  interface Status {
    configured: boolean;
    url: string | null;
    /** Restored from Booth Cloud and not yet confirmed: reads only, doesn't sync. */
    detached?: boolean;
    lastOkAt: string | null;
    lastError: string | null;
    outbox: number;
    cloud: { snapshotAt: string | null } | null;
    desktopMigration: string | null;
    cloudMigration: string | null;
    /** Recovery codes still unspent on the cloud; null when it can't be asked. */
    recovery: { left: number; withKey: number } | null;
  }
  interface Device { id: string; kind: 'desktop' | 'phone'; name: string; lastSeenAt: string | null; thisMac: boolean }
  /** `phones`: the phones already listed when the code was made, so a new one shows it was claimed. */
  interface Pairing { code: string; expiresAt: string; pairUrl: string; svg: string; phones: string[] }

  let status = $state<Status | null>(null);
  let devices = $state<Device[] | null>(null);
  let devicesProblem = $state<string | null>(null);

  let address = $state('');
  let secret = $state('');
  let busy = $state(false);
  let problem = $state<string | null>(null);
  let recoveryCodes = $state<string[] | null>(null);
  let warning = $state<string | null>(null);

  let pairing = $state<Pairing | null>(null);
  let pairProblem = $state<string | null>(null);
  let removing = $state<string | null>(null);
  let disconnecting = $state(false);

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
        // A phone just claimed the code on screen: it's done its job.
        const known = pairing?.phones;
        if (known && data.devices.some((d: Device) => d.kind === 'phone' && !known.includes(d.id))) pairing = null;
      } else {
        devicesProblem = res.status === 502 ? 'Can’t reach Booth Cloud to list devices.' : 'Couldn’t list devices.';
      }
    } catch {
      devicesProblem = 'Couldn’t list devices.';
    }
  }

  /** Status every 10 seconds while connected; devices too, and every 3 while a pairing code waits for a phone. */
  async function refresh() {
    if (timer) clearTimeout(timer);
    await loadStatus();
    if (status?.configured) await loadDevices();
    if (status?.configured) timer = setTimeout(() => void refresh(), pairing ? 3_000 : 10_000);
  }

  async function connect(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    problem = null;
    try {
      const res = await fetch('/api/cloud/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: address.trim(), setupSecret: secret }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) { problem = connectProblem(res.status, data?.error); return; }
      secret = '';
      address = '';
      recoveryCodes = Array.isArray(data?.recoveryCodes) ? data.recoveryCodes.map((c: unknown) => String(c)) : [];
      warning = typeof data?.warning === 'string' ? data.warning : null;
      await refresh();
    } catch {
      problem = 'Couldn’t reach Booth on this Mac.';
    } finally {
      busy = false;
    }
  }

  function connectProblem(code: number, error: unknown): string {
    if (code === 400) return error === 'setup secret required' ? 'Enter the setup secret.' : 'That address doesn’t look right. It starts with https://';
    if (code === 403) return 'That setup secret isn’t right.';
    if (code === 409) return error === 'already_connected' ? 'This Mac is already connected to a Booth Cloud.' : 'That Booth Cloud already belongs to a Mac.';
    if (code === 429) return 'Too many tries. Wait a minute and try again.';
    if (code === 502) return error === 'unreachable' ? 'Can’t reach that address.' : 'That address didn’t answer like a Booth Cloud.';
    return 'Couldn’t connect.';
  }

  async function addPhone() {
    pairProblem = null;
    try {
      const res = await fetch('/api/cloud/pair', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.pairUrl !== 'string') {
        pairProblem = res.status === 502 ? 'Can’t reach Booth Cloud.' : 'Couldn’t make a pairing code.';
        return;
      }
      // Loaded on demand: only adding a phone needs the QR-code library.
      const { default: QRCode } = await import('qrcode');
      const svg = await QRCode.toString(data.pairUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      pairing = { code: data.code, expiresAt: data.expiresAt, pairUrl: data.pairUrl, svg, phones: phones.map((d) => d.id) };
      now = Date.now();
      void refresh();
    } catch {
      pairProblem = 'Couldn’t make a pairing code.';
    }
  }

  async function remove(id: string) {
    removing = null;
    const res = await fetch(`/api/cloud/devices?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null);
    devicesProblem = res?.ok ? null : 'Couldn’t remove that phone.';
    await loadDevices();
  }

  let restoring = $state(false);
  let claiming = $state(false);
  let claimProblem = $state<string | null>(null);
  /** "This is my Mac now": the other Mac is signed out, new recovery codes are shown once, syncing starts. */
  async function claimThisMac() {
    claiming = true;
    claimProblem = null;
    const res = await fetch('/api/cloud/this-mac', { method: 'POST' }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    claiming = false;
    if (!res?.ok) { claimProblem = res?.status === 502 || !res ? 'Can’t reach Booth Cloud.' : (data?.error ?? 'Something went wrong.'); return; }
    recoveryCodes = data.codes;
    await refresh();
  }

  async function disconnect() {
    disconnecting = false;
    await fetch('/api/cloud/connect', { method: 'DELETE' }).catch(() => null);
    pairing = null;
    devices = null;
    await refresh();
  }

  const problemText = $derived(status ? syncProblem(status) : null);
  const pairLeft = $derived(pairing ? Date.parse(pairing.expiresAt) - now : 0);
  const phones = $derived(devices?.filter((d) => d.kind === 'phone') ?? []);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  onMount(() => {
    void refresh();
    const clock = setInterval(() => (now = Date.now()), 1000);
    return () => { clearInterval(clock); if (timer) clearTimeout(timer); };
  });
</script>

<section class="cloud" data-testid="cloud-panel">
  <div class="line"><span class="label">booth cloud</span>
    {#if status?.configured && !disconnecting}<button class="link right" onclick={() => (disconnecting = true)}>disconnect</button>{/if}
  </div>

  {#if recoveryCodes}
    <RecoveryCodes codes={recoveryCodes} note="Keep these somewhere safe. Each one gets you back in if you lose this Mac." {warning} onDone={() => { recoveryCodes = null; warning = null; }} />
  {/if}

  {#if status && !status.configured}
    <p>Booth Cloud lets you use your library from your phone while this Mac is closed.</p>
    <form onsubmit={connect}>
      <label class="visually-hidden" for="cloud-address">Booth Cloud address</label>
      <input id="cloud-address" bind:value={address} placeholder="https://…" spellcheck="false" autocomplete="off" inputmode="url" disabled={busy} />
      <label class="visually-hidden" for="cloud-secret">Setup secret</label>
      <input id="cloud-secret" type="password" bind:value={secret} placeholder="Setup secret" autocomplete="off" disabled={busy} />
      <button class="button secondary" type="submit" disabled={!address.trim() || !secret || busy}>{busy ? 'Connecting…' : 'Connect'}</button>
    </form>
    {#if problem}<p class="problem">{problem}</p>{/if}
    {#if restoring}
      <RestoreFlow onConnected={() => void refresh()} />
    {:else}
      <div class="row"><button class="link" onclick={() => (restoring = true)}>Restore your library from Booth Cloud</button></div>
    {/if}
  {:else if status?.configured}
    {#if disconnecting}
      <div class="row confirm">This Mac stops syncing with Booth Cloud. Edits waiting to send stay here for the next connection; phones keep what they last saw.
        <button class="button secondary" onclick={disconnect}>Disconnect</button>
        <button class="link" onclick={() => (disconnecting = false)}>cancel</button></div>
    {/if}
    <div class="line"><span class="name" data-testid="cloud-url">{status.url}</span></div>
    {#if status.detached}
      <p class="warn" data-testid="cloud-detached">This Mac was restored from Booth Cloud and isn’t syncing yet.</p>
      <div class="row">
        <button class="button secondary" disabled={claiming} onclick={claimThisMac}>{claiming ? 'Confirming…' : 'This is my Mac now'}</button>
        <span class="muted inline">Your other Mac will be signed out of Booth Cloud.</span>
      </div>
      {#if claimProblem}<p class="problem">{claimProblem}</p>{/if}
      <RestoreFlow connected />
    {:else}
    <div class="muted" data-testid="cloud-sync">
      {status.lastOkAt ? `Last synced ${agoText(status.lastOkAt, now)}.` : 'Not synced yet.'}
      {#if status.outbox}{plural(status.outbox, 'edit', 'edits')} waiting to send.{/if}
      {#if status.cloud?.snapshotAt}Last snapshot: {agoText(status.cloud.snapshotAt, now)}.{/if}
    </div>
    {#if status.recovery}<div class="muted" data-testid="cloud-recovery">{plural(status.recovery.left, 'recovery code', 'recovery codes')} left.</div>{/if}
    {#if problemText}<p class="warn" data-testid="cloud-problem" title={status.lastError ?? ''}>{problemText}</p>{/if}
    {/if}

    <div class="sub-label">devices</div>
    {#if devices}
      {#each devices as d (d.id)}
        <div class="device" data-testid="cloud-device">
          <span class="name">{d.name}</span>
          <span class="kind">{d.kind === 'phone' ? 'phone' : d.thisMac ? 'this Mac' : 'Mac'}</span>
          {#if d.lastSeenAt && !d.thisMac}<span class="muted inline">seen {agoText(d.lastSeenAt, now)}</span>{/if}
          {#if d.kind === 'phone'}
            {#if removing === d.id}
              <span class="confirm right">Sign this phone out?
                <button class="button secondary" onclick={() => remove(d.id)}>Remove</button>
                <button class="link" onclick={() => (removing = null)}>cancel</button></span>
            {:else}
              <button class="link right" onclick={() => (removing = d.id)}>remove</button>
            {/if}
          {/if}
        </div>
      {/each}
      {#if !phones.length}<div class="muted">No phones yet.</div>{/if}
    {/if}
    {#if devicesProblem}<p class="problem">{devicesProblem}</p>{/if}

    {#if pairing}
      <div class="pair" data-testid="cloud-pair">
        {#if pairLeft > 0}
          <div class="qr" role="img" aria-label="QR code for pairing a phone">{@html pairing.svg}</div>
          <div class="pair-text">
            <p>Scan this with your phone’s camera within 5 minutes.</p>
            <div class="muted">Code <code data-testid="cloud-pair-code">{pairing.code}</code> · {countdownText(pairLeft)} left</div>
            <div class="row">
              <button class="button secondary" onclick={addPhone}>New code</button>
              <button class="link" onclick={() => (pairing = null)}>done</button>
            </div>
          </div>
        {:else}
          <div class="pair-text">
            <p>That code has expired.</p>
            <div class="row">
              <button class="button secondary" onclick={addPhone}>New code</button>
              <button class="link" onclick={() => (pairing = null)}>done</button>
            </div>
          </div>
        {/if}
      </div>
    {:else}
      <div class="row"><button class="button secondary" onclick={addPhone}>Add a phone</button></div>
    {/if}
    {#if pairProblem}<p class="problem">{pairProblem}</p>{/if}
  {/if}
</section>

<style>
  .cloud { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
  .line { line-height: 1.6; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .label, .sub-label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .sub-label { display: block; margin-top: 10px; font-size: 10px; }
  .name { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
  .kind { font-size: 10px; color: var(--text-subtle); border: 1px solid var(--border-strong); border-radius: 3px; padding: 0 4px; }
  .device { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 6px 0; border-top: 1px solid var(--border); min-height: 28px; }
  .device:first-of-type { border-top: 0; }
  .right { margin-left: auto; }
  .confirm { color: var(--text-muted); font-size: 12px; display: inline-flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .row.confirm { display: flex; margin-bottom: 8px; }
  .muted { color: var(--text-subtle); display: block; }
  .muted.inline { display: inline; font-size: 12px; }
  p { margin: 0 0 8px; line-height: 1.5; color: var(--text-muted); }
  .warn { color: var(--warn, #d69a2c); font-size: 12px; margin-top: 6px; }
  .problem { color: var(--danger); margin-top: 8px; }
  .row { display: flex; gap: 12px; align-items: center; margin-top: 8px; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  form { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  input {
    flex: 1; min-width: 140px; height: 28px; padding: 0 10px;
    background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: var(--radius); font-size: 12px;
  }
  .button {
    display: inline-flex; align-items: center; height: 28px; padding: 0 12px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button:disabled { opacity: 0.5; cursor: default; }
  code { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; color: var(--text); letter-spacing: 0.04em; user-select: all; }
  .pair { display: flex; gap: 14px; align-items: flex-start; margin-top: 10px; flex-wrap: wrap; }
  /* Dark on white whatever the theme: phone cameras read that most reliably. */
  .qr { width: 168px; height: 168px; flex: none; background: #fff; border-radius: var(--radius); padding: 6px; box-sizing: border-box; }
  .qr :global(svg) { display: block; width: 100%; height: 100%; }
  .pair-text { flex: 1; min-width: 180px; font-variant-numeric: tabular-nums; }
  .visually-hidden {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
</style>
