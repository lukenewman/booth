<script lang="ts">
  /**
   * Connecting rekordbox in the first run (BOO-341): how to export the collection, which file that
   * made, then the same import Settings has, without its dialog.
   */
  import { onMount, tick } from 'svelte';
  import RekordboxImport from '../RekordboxImport.svelte';

  let { onStarted }: { onStarted: () => void } = $props();

  interface Status { path: string | null; suggested: string | null; canChooseFile: boolean }
  let status = $state<Status | null>(null);
  /** Back to the steps from an export that's already connected. */
  let choosing = $state(false);
  let busy = $state(false);
  let problem = $state<string | null>(null);
  let typed = $state('');
  let step = $state<HTMLElement | null>(null);

  /** The button just pressed is gone or was disabled, which drops keyboard focus: pick it up here. */
  async function land() {
    await tick();
    step?.focus();
  }

  function steps(open: boolean) {
    choosing = open;
    problem = null;
    void land();
  }

  const PROBLEMS: Record<string, string> = {
    missing: 'There’s no file there. Export it from rekordbox first, as below.',
    no_permission: 'macOS won’t let Booth read that file. Open System Settings > Privacy & Security > Files & Folders, turn on its folder under booth, then choose it again.',
    not_an_export: 'That isn’t a rekordbox collection export. To get one:',
  };

  async function load() {
    const res = await fetch('/api/setup/rekordbox').catch(() => null);
    if (res?.ok) status = await res.json();
    else problem = 'Booth didn’t answer. Go back and try again.';
  }
  onMount(load);

  async function connect(path: string) {
    busy = true;
    problem = null;
    try {
      const res = await fetch('/api/setup/rekordbox', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
      const body = await res.json().catch(() => null);
      if (!res.ok) { problem = PROBLEMS[body?.problem] ?? 'Something went wrong. Try again.'; return; }
      await load();
      choosing = false;
    } catch {
      problem = 'Booth didn’t answer. Try again.';
    } finally {
      busy = false;
      void land();
    }
  }

  async function choose() {
    busy = true;
    try {
      const body = await fetch('/api/setup/rekordbox/choose', { method: 'POST' }).then((r) => r.json());
      if (body?.path) await connect(body.path);
    } catch {
      problem = 'Booth didn’t answer. Try again.';
    } finally {
      busy = false;
      void land();
    }
  }
</script>

<div class="step" bind:this={step} tabindex="-1">
{#if status?.path && !choosing}
  <p class="file">{status.path.split('/').pop()} <button class="link" onclick={() => steps(true)}>Choose another file</button></p>
  <RekordboxImport inline firstRun {onStarted} />
{:else if status}
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  <ol>
    <li>In rekordbox, choose <em>File &gt; Export Collection in xml format</em>.</li>
    <li>Save it somewhere you’ll find it, like Documents.</li>
    <li>Choose that file here.</li>
  </ol>
  <p class="note">Booth only reads that file. Nothing in rekordbox changes.</p>
  <div class="actions">
    {#if status.suggested}<button class="button primary" disabled={busy} onclick={() => connect(status!.suggested!)}>Use {status.suggested}</button>{/if}
    {#if status.canChooseFile}<button class="button {status.suggested ? 'secondary' : 'primary'}" disabled={busy} onclick={choose}>Choose file…</button>{/if}
    {#if status.path}<button class="button secondary" disabled={busy} onclick={() => steps(false)}>Cancel</button>{/if}
  </div>
  {#if !status.canChooseFile}
    <form onsubmit={(e) => { e.preventDefault(); if (typed.trim()) void connect(typed.trim()); }}>
      <label class="visually-hidden" for="rekordbox-export">Location of the export</label>
      <input id="rekordbox-export" bind:value={typed} placeholder="~/Documents/rekordbox.xml" spellcheck="false" autocomplete="off" />
      <button class="button secondary" type="submit" disabled={busy || !typed.trim()}>Use this file</button>
    </form>
  {/if}
{:else if problem}
  <p class="problem" role="alert">{problem}</p>
{/if}
</div>

<style>
  .step:focus { outline: none; }
  p { margin: 0 0 10px; line-height: 1.5; }
  .file { color: var(--text-subtle); font-size: 12px; margin-bottom: 14px; }
  .note { color: var(--text-subtle); font-size: 12px; }
  .problem { color: var(--danger); }
  ol { margin: 0 0 12px; padding-left: 20px; line-height: 1.6; color: var(--text-muted); }
  em { font-style: normal; color: var(--text); }
  .link { background: none; border: 0; padding: 0; margin-left: 6px; color: var(--text-subtle); text-decoration: underline; cursor: pointer; font: inherit; }
  .actions, form { display: flex; gap: 8px; flex-wrap: wrap; }
  form { margin-top: 8px; }
  .button { display: inline-flex; align-items: center; height: 32px; padding: 0 14px; border-radius: var(--radius); font: inherit; font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer; }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.primary { background: var(--accent); color: var(--bg-sunken); }
  .button.primary:hover:not(:disabled) { background: var(--accent-strong); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .button:focus-visible, input:focus-visible, .link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  input { flex: 1; min-width: 180px; height: 32px; padding: 0 10px; background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: var(--radius); font-size: 13px; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
