<script lang="ts">
  /**
   * Restoring a whole library onto this Mac from Booth Cloud: the cloud's
   * address and a recovery code, then a snapshot (newest first), then where
   * each place goes, then progress while the files come back. `connected`:
   * this Mac is already signed in (detached), so the code step is skipped.
   */
  import { onMount } from 'svelte';
  import { chooseFolder } from '$lib/pickFolder';
  import { formatBytes } from '$lib/stores/backup.svelte';

  let { connected = false, onConnected }: { connected?: boolean; onConnected?: () => void } = $props();

  type Snapshot = { name: string; at: string; size: number };
  type PlaceSummary = { name: string; oldPath: string; files: number; bytes: number };
  type Run = { state: string; filesTotal: number; filesDone: number; bytesTotal: number; bytesDone: number; restored: number; failed: number; error: string | null };

  let step = $state<'code' | 'snapshot' | 'places' | 'reopen' | 'files' | 'done'>('code');
  let address = $state('');
  let code = $state('');
  let busy = $state(false);
  let problem = $state<string | null>(null);
  let snapshots = $state<Snapshot[]>([]);
  let chosen = $state('');
  let summary = $state<{ places: PlaceSummary[]; tracks: number; releases: number; playlists: number } | null>(null);
  let targets = $state<Record<string, string>>({});
  let run = $state<Run | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const n = (x: number) => x.toLocaleString();
  const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  async function poll() {
    const s = await fetch('/api/restore/state').then((r) => r.json()).catch(() => null);
    if (s?.phase === 'files') { step = 'files'; run = s.run; }
    else if (s?.phase === 'done') { step = 'done'; run = s.run; }
    if (timer) clearTimeout(timer);
    if (s?.phase === 'files') timer = setTimeout(() => void poll(), 2000);
  }

  async function loadSnapshots() {
    busy = true;
    problem = null;
    const res = await fetch('/api/restore/snapshots').catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    busy = false;
    if (!res?.ok) { problem = res?.status === 502 || !res ? 'Booth Cloud can’t be reached.' : 'Couldn’t list the backups.'; return; }
    snapshots = data.snapshots;
    chosen = snapshots[0]?.name ?? '';
    step = 'snapshot';
    if (!snapshots.length) problem = 'This Booth Cloud has no database backup yet.';
  }

  async function recover(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    problem = null;
    const res = await post('/api/restore/recover', { url: address.trim(), code: code.trim() }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    busy = false;
    if (!res?.ok) {
      problem = data?.error === 'wrong_code' ? 'That code didn’t work. Codes from before Booth Cloud backup was turned on can’t restore a backup.'
        : data?.error === 'no_backup' ? 'That Booth Cloud has no backup to restore.'
        : data?.error === 'unreachable' || !res ? 'Booth Cloud can’t be reached at that address.'
        : data?.error === 'already_connected' ? 'This Mac is already connected to a Booth Cloud.'
        : 'Check the address.';
      return;
    }
    code = '';
    onConnected?.();
    await loadSnapshots();
  }

  async function prepare() {
    busy = true;
    problem = null;
    const res = await post('/api/restore/prepare', { snapshot: chosen }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    busy = false;
    if (!res?.ok) { problem = data?.error === 'has_library' ? 'This Mac already has a library. Restoring onto it would replace it, so Booth won’t.' : (data?.error ?? 'Booth Cloud can’t be reached.'); return; }
    summary = data;
    targets = Object.fromEntries(data.places.filter((p: PlaceSummary) => p.name !== 'Other').map((p: PlaceSummary) => [p.name, p.oldPath]));
    step = 'places';
  }

  async function pick(name: string) {
    const r = await chooseFolder(`Where should ${name} go on this Mac?`, targets[name]);
    if (r.path) targets[name] = r.path;
  }

  async function start() {
    busy = true;
    problem = null;
    const res = await post('/api/restore/start', { places: targets }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    busy = false;
    if (!res?.ok) { problem = data?.error ?? 'Something went wrong.'; return; }
    step = data.relaunching ? 'files' : 'reopen';
  }

  onMount(() => {
    void poll().then(() => { if (step === 'code' && connected) void loadSnapshots(); });
    return () => { if (timer) clearTimeout(timer); };
  });
</script>

<div class="restore" data-testid="restore-flow">
  {#if step === 'code'}
    <p>Enter your Booth Cloud’s address and one of the recovery codes you were given when you turned on backup.</p>
    <form onsubmit={recover}>
      <label class="visually-hidden" for="restore-address">Booth Cloud address</label>
      <input id="restore-address" bind:value={address} placeholder="https://…" spellcheck="false" autocomplete="off" inputmode="url" disabled={busy} />
      <label class="visually-hidden" for="restore-code">Recovery code</label>
      <input id="restore-code" bind:value={code} placeholder="XXXX-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off" disabled={busy} />
      <button class="button secondary" type="submit" disabled={!address.trim() || !code.trim() || busy}>{busy ? 'Checking…' : 'Continue'}</button>
    </form>
  {:else if step === 'snapshot'}
    {#if snapshots.length}
      <p>Which backup? The newest is chosen.</p>
      {#each snapshots as s (s.name)}
        <label class="choice"><input type="radio" bind:group={chosen} value={s.name} /> {date(s.at)} <span class="muted inline">({formatBytes(s.size)})</span></label>
      {/each}
      <div class="row"><button class="button secondary" disabled={!chosen || busy} onclick={prepare}>{busy ? 'Downloading…' : 'Continue'}</button></div>
    {/if}
  {:else if step === 'places' && summary}
    <p>{n(summary.tracks)} tracks, {n(summary.releases)} releases and {n(summary.playlists)} playlists. Choose where each place goes; each starts where it was.</p>
    {#each summary.places as p (p.name)}
      <div class="place">
        <span class="name">{p.name === 'iTunes' ? 'Apple Music' : p.name}</span>
        <span class="muted inline">{n(p.files)} files · {formatBytes(p.bytes)}</span>
        {#if p.name === 'Other'}
          <div class="muted">Kept at the same paths as before.</div>
        {:else}
          <div class="row"><span class="path">{targets[p.name]}</span><button class="link" onclick={() => pick(p.name)}>change…</button></div>
        {/if}
      </div>
    {/each}
    {#if summary.places.some((p) => p.name === 'iTunes')}
      <p class="muted">Files restored into Apple Music’s folder aren’t added to the Music app’s own library. You can let Booth manage those releases, or add them to the Music app yourself.</p>
    {/if}
    <div class="row"><button class="button secondary" disabled={busy} onclick={start}>{busy ? 'Starting…' : 'Restore'}</button></div>
  {:else if step === 'reopen'}
    <p class="warn">Quit and reopen Booth to finish restoring.</p>
  {:else if step === 'files'}
    {#if run && run.state === 'running'}
      <div class="muted"><span class="spinner" aria-hidden="true"></span>Restoring… {n(run.filesDone)} of {n(run.filesTotal)} files · {formatBytes(run.bytesDone)} of {formatBytes(run.bytesTotal)}</div>
      <progress max={run.bytesTotal || 1} value={run.bytesDone}></progress>
    {:else if run && run.state !== 'running'}
      <p class="warn">{run.error ?? (run.state === 'stopped' ? 'Restoring stopped part-way; reopening Booth carries on.' : `${n(run.failed)} files couldn’t be restored; reopening Booth tries them again.`)}</p>
    {:else}
      <div class="muted"><span class="spinner" aria-hidden="true"></span>Opening the restored library…</div>
    {/if}
  {:else if step === 'done'}
    <p>Your library is back{#if run}: {n(run.restored)} files restored{/if}. When you’re ready, choose “This is my Mac now” above to start syncing and backing up from this Mac.</p>
  {/if}
  {#if problem}<p class="problem">{problem}</p>{/if}
</div>

<style>
  .restore { display: flex; flex-direction: column; gap: 8px; }
  .choice { display: flex; gap: 6px; align-items: center; font-size: 12px; }
  .place { display: flex; flex-direction: column; gap: 2px; }
  .path { font-family: var(--font-mono, monospace); font-size: 11px; }
  .row { display: flex; gap: 8px; align-items: center; }
  .inline { display: inline; }
</style>
