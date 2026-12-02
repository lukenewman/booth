<script lang="ts">
  /**
   * The first takeover's question (BOO-182): where Booth keeps the files it
   * manages. Asked as its own step, with the drive's free space and what the
   * library would need, because it's where a whole library may end up. Saves
   * the folder, then calls onChosen.
   */
  import { chooseFolder } from '$lib/pickFolder';
  import { formatBytes } from '$lib/stores/backup.svelte';

  let { suggested, needBytes = 0, onChosen, onCancel }: {
    suggested: string;
    /** What this first step copies (a sample's releases, one release). */
    needBytes?: number;
    onChosen: (path: string) => void;
    onCancel?: () => void;
  } = $props();

  interface Space { drive: string | null; freeBytes: number | null; libraryBytes: number; libraryFiles: number }

  // svelte-ignore state_referenced_locally
  let path = $state(suggested);
  let space = $state<Space | null>(null);
  let problem = $state<string | null>(null);
  let busy = $state(false);

  $effect(() => {
    const p = path;
    space = null;
    fetch(`/api/takeover/folder?path=${encodeURIComponent(p)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => { if (p === path) space = s; })
      .catch(() => {});
  });

  async function pick() {
    const r = await chooseFolder('Choose where Booth keeps the files it manages', '~/Music');
    if (r.error) { problem = r.error; return; }
    if (r.path) { path = r.path; problem = null; }
  }

  async function confirm() {
    busy = true;
    problem = null;
    try {
      const res = await fetch('/api/takeover/folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { problem = body.error ?? 'That folder won’t do.'; return; }
      onChosen(body.path ?? path);
    } finally {
      busy = false;
    }
  }

  const tight = $derived(!!space && space.freeBytes !== null && space.freeBytes < space.libraryBytes);
  const tooSmall = $derived(!!space && space.freeBytes !== null && space.freeBytes < needBytes);
</script>

<div class="step" role="group" aria-labelledby="booth-folder-q">
  <h4 id="booth-folder-q">Where should Booth keep its copies?</h4>
  <p>All of Booth’s copies go in one folder. Over time it can grow to hold your whole library, so pick a drive with room.</p>
  <div class="choice">
    <span class="path" title={path}>{path}</span>
    <button type="button" class="link" onclick={pick} disabled={busy}>Choose another folder…</button>
  </div>
  {#if space}
    <ul class="facts">
      <li>On {space.drive ?? 'this Mac’s disk'}{#if space.freeBytes !== null}: <strong>{formatBytes(space.freeBytes)} free</strong>{/if}</li>
      {#if needBytes > 0}<li>This first step copies {formatBytes(needBytes)}</li>{/if}
      {#if space.libraryFiles > 0}<li class:warn={tight}>Your whole library is {formatBytes(space.libraryBytes)}{#if tight}: more than this drive has free{/if}</li>{/if}
    </ul>
  {/if}
  {#if tooSmall}<p class="problem">Not enough room here for this step. Choose a folder on another drive.</p>{/if}
  {#if problem}<p class="problem">{problem}</p>{/if}
  <div class="row">
    <button type="button" class="button primary" onclick={confirm} disabled={busy || tooSmall}>{busy ? 'Saving…' : 'Keep Booth’s copies here'}</button>
    {#if onCancel}<button type="button" class="link" onclick={onCancel}>cancel</button>{/if}
  </div>
</div>

<style>
  .step { border: 1px solid var(--border-strong); border-radius: var(--radius); padding: 12px 14px; margin: 8px 0; background: var(--bg-input); }
  h4 { margin: 0 0 6px; font-size: 13px; color: var(--text); font-weight: 600; }
  p { margin: 0 0 8px; line-height: 1.5; color: var(--text-muted); font-size: 12px; }
  .choice { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; margin: 4px 0 6px; }
  .path { font-family: var(--font-mono); font-size: 12.5px; color: var(--text); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
  .facts { list-style: none; padding: 0; margin: 0 0 8px; font-size: 12px; color: var(--text-muted); line-height: 1.6; }
  .facts strong { color: var(--text); font-weight: 600; }
  .warn { color: var(--warn, #d69a2c); }
  .problem { color: var(--danger); }
  .row { display: flex; gap: 12px; align-items: center; margin-top: 4px; flex-wrap: wrap; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .button {
    display: inline-flex; align-items: center; height: 28px; padding: 0 12px; font: inherit; font-size: 12px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer;
  }
  .button.primary { background: var(--bg); border-color: var(--accent); color: var(--accent); }
  .button:disabled { opacity: 0.5; cursor: default; }
</style>
