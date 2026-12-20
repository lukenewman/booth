<script lang="ts">
  /**
   * rekordbox's collection export: connecting it, importing from it, and how
   * the last import went. Booth reads it only when you import (tracks, cues,
   * grids, tempo, key and playlists); nothing is written back to rekordbox.
   */
  import { onMount, untrack } from 'svelte';
  import { importFailed, importProgress, importResult } from '$lib/rekordboxImport';
  import { rekordboxImport } from '$lib/stores/rekordboxImport.svelte';
  import RekordboxImport from './RekordboxImport.svelte';

  interface Last {
    at: string;
    path: string;
    error?: string;
    entries?: number;
    matched?: number;
    withGrid?: number;
    withCues?: number;
  }
  interface Status { path: string | null; modifiedAt: string | null; last: Last | null; suggested: string | null }

  let { onConnected }: { onConnected?: () => void } = $props();

  let status = $state<Status | null>(null);
  let path = $state('');
  let busy = $state(false);
  let problem = $state<string | null>(null);
  const now = $derived(rekordboxImport.state);

  const PROBLEMS: Record<string, string> = {
    missing: 'No file there. In rekordbox: File → Export Collection in xml format.',
    no_permission: 'macOS won’t let Booth read that file.',
    not_an_export: 'That isn’t a rekordbox collection export.',
  };

  async function load() {
    status = await fetch('/api/setup/rekordbox').then((r) => r.json()).catch(() => status);
    if (status?.suggested && !path) path = status.suggested;
  }

  async function connect() {
    busy = true;
    problem = null;
    try {
      const res = await fetch('/api/setup/rekordbox', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: path.trim() }),
      });
      const body = await res.json();
      if (!res.ok) { problem = PROBLEMS[body.problem] ?? 'Something went wrong.'; return; }
      await load();
      onConnected?.();
      // Nothing is read until you choose what comes over.
      rekordboxImport.open = true;
    } finally {
      busy = false;
    }
  }

  async function disconnect() {
    busy = true;
    try {
      await fetch('/api/setup/rekordbox', { method: 'DELETE' });
      await Promise.all([load(), rekordboxImport.load()]);
      onConnected?.();
    } finally {
      busy = false;
    }
  }

  async function retry() {
    // Refused, as when the export changed since: the dialog says why and shows the new numbers.
    if (!(await rekordboxImport.retry())) rekordboxImport.open = true;
  }

  onMount(() => {
    void rekordboxImport.load();
    return () => { rekordboxImport.open = false; };
  });
  // Now, and whenever an import ends.
  $effect(() => {
    void rekordboxImport.ended;
    untrack(() => void load());
  });

  const n = (x: number | undefined) => (x ?? 0).toLocaleString();
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
</script>

<section class="rekordbox">
  {#if status?.path}
    <div class="line"><span class="label">rekordbox</span> <span class="name" title={status.path}>{status.path.split('/').pop()}</span>
      {#if status.modifiedAt}<span class="muted"> · exported {day(status.modifiedAt)}</span>{/if}</div>
    {#if status.last?.error}
      <div class="line problem">Couldn’t read it: {status.last.error}</div>
    {:else if status.last}
      <div class="line muted">Last imported {when(status.last.at)}</div>
      <div class="line muted">
        {n(status.last.matched)} of {n(status.last.entries)} tracks matched · {n(status.last.withGrid)} with beat grids · {n(status.last.withCues)} with cues
      </div>
    {:else}
      <div class="line muted">Not imported yet.</div>
    {/if}
    {#if rekordboxImport.busy}
      <div class="line" role="status">{rekordboxImport.starting ? 'Reading the export…' : importProgress(now)}</div>
    {:else if now.phase === 'failed'}
      <div class="line problem" role="alert">{importFailed(now)} <button class="link" onclick={retry}>Try again</button></div>
    {:else if now.phase === 'done'}
      {#each importResult(now) as line (line)}<div class="line">{line}</div>{/each}
    {/if}
    <div class="actions"><button class="button secondary" disabled={busy || rekordboxImport.busy} onclick={() => (rekordboxImport.open = true)}>Import from rekordbox</button></div>
    <p class="note">Export again after changing your collection in rekordbox, then import. Cues set on a USB stick inside rekordbox stay on the stick and never reach the export.</p>
    <p class="note"><button class="link" disabled={busy || rekordboxImport.busy} onclick={disconnect}>Disconnect</button> Your tracks stay. Cues, grids, tempo and key from rekordbox go.</p>
  {:else if status}
    <p>Connect rekordbox’s collection export to bring your tracks, cues, grids and playlists into Booth. Booth only reads it, and only when you import.</p>
    <form onsubmit={(e) => { e.preventDefault(); void connect(); }}>
      <label class="visually-hidden" for="rekordbox-path">rekordbox export file</label>
      <input id="rekordbox-path" bind:value={path} placeholder="~/Documents/rekordbox.xml" spellcheck="false" autocomplete="off" disabled={busy} />
      <button class="button secondary" type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
    </form>
    {#if problem}<p class="problem">{problem}</p>{/if}
  {/if}
</section>

{#if rekordboxImport.open}<RekordboxImport onClose={() => (rekordboxImport.open = false)} />{/if}

<style>
  .rekordbox { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
  .line { line-height: 1.6; }
  .label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .name { color: var(--text); font-weight: 600; }
  .muted { color: var(--text-subtle); }
  p { margin: 0 0 8px; line-height: 1.5; color: var(--text-muted); }
  .note { margin-top: 6px; font-size: 11px; color: var(--text-subtle); }
  .problem { color: var(--danger); margin-top: 8px; }
  .actions { margin: 8px 0 4px; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); text-decoration: underline; cursor: pointer; font: inherit; }
  form { display: flex; gap: 8px; flex-wrap: wrap; }
  input {
    flex: 1; min-width: 0; height: 28px; padding: 0 10px;
    background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: var(--radius); font-size: 12px;
  }
  .button {
    display: inline-flex; align-items: center; height: 28px; padding: 0 12px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.secondary:hover:not(:disabled) { border-color: var(--text-subtle); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .visually-hidden {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
</style>
