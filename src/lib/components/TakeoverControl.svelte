<script lang="ts">
  /**
   * On a release's detail: "Managed", which opens what you can do about it
   * (ManagedControl), or "Linked" with where its files live and "Manage".
   * While copying it checks back until the copy lands. A release that came in
   * through the drop folder has no original, so it is Managed with no way
   * back and no hand-over.
   */
  import { onDestroy } from 'svelte';
  import ManagedWhy from './ManagedWhy.svelte';
  import ManagedControl from './ManagedControl.svelte';
  import BoothFolderStep from './BoothFolderStep.svelte';

  let { releaseId, onState }: { releaseId: string; onState?: (s: { owned: number; inPlace: number }) => void } = $props();

  interface State { owned: number; copies: number; inPlace: number; missing: number; linkedAt: string[]; folder: string; undo: { files: { copy: string; original: string }[]; lost: string[] } | null }
  let s = $state<State | null>(null);
  let busy = $state(false);
  let copying = $state(false);
  let showWhy = $state(false);
  let problem = $state<string | null>(null);
  /** Set when Booth's folder hasn't been chosen yet: that question comes first (BOO-182). */
  let askFolder = $state<{ suggested: string } | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;

  function stopWatching() { if (timer) clearTimeout(timer); timer = null; copying = false; }

  async function load(id: string) {
    stopWatching();
    s = null; problem = null; showWhy = false; askFolder = null;
    try { s = await fetch(`/api/takeover/release/${id}`).then((r) => r.json()); } catch { s = null; }
    if (s && id === releaseId) onState?.({ owned: s.owned, inPlace: s.inPlace });
  }
  $effect(() => { void load(releaseId); });
  onDestroy(stopWatching);

  /** Check every 1.5 s until the copying finishes, then show how it went. */
  async function watch(id: string) {
    const status = await fetch('/api/takeover').then((r) => r.json()).catch(() => null);
    if (id !== releaseId) return;
    if (status?.running) { timer = setTimeout(() => void watch(id), 1500); return; }
    const failed = status?.lastRun?.failed?.find((f: { releaseId: string }) => f.releaseId === id);
    await load(id);
    if (failed) problem = `Couldn’t copy it: ${failed.error}. Nothing changed.`;
  }

  async function manage() {
    busy = true;
    problem = null;
    const folder = (await fetch('/api/takeover').then((r) => r.json()).catch(() => null))?.folder;
    if (folder && !folder.chosen) {
      busy = false;
      askFolder = { suggested: folder.suggested };
      return;
    }
    const res = await fetch('/api/takeover', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ releaseIds: [releaseId] }) });
    busy = false;
    if (!res.ok) { problem = (await res.json()).error ?? 'Couldn’t start.'; return; }
    copying = true;
    timer = setTimeout(() => void watch(releaseId), 800);
  }

  const linkedTitle = $derived(s?.linkedAt.length ? `Booth reads these files where they are: ${s.linkedAt.join(', ')}` : '');
</script>

{#if s && (s.owned || s.inPlace)}
  <div class="takeover-control">
    {#if s.owned && !s.inPlace}
      {#if s.copies < s.owned}
        <span class="badge managed" title={`Booth manages these files, in ${s.folder}`}>Managed</span>
        <span class="muted">added through Add to Library</span>
      {:else}
        <ManagedControl unit={releaseId} owned={s.owned} folder={s.folder} lost={s.undo?.lost ?? []} onUnmanaged={() => void load(releaseId)} />
      {/if}
    {:else}
      <span class="badge" title={linkedTitle}>Linked</span>
      {#if s.linkedAt.length}<span class="where" title={linkedTitle}>{s.linkedAt.join(' · ')}</span>{/if}
      {#if copying}
        <span class="muted"><span class="spinner" aria-hidden="true"></span>Copying into Booth’s folder…</span>
      {:else if !s.missing}
        <button class="link" disabled={busy} onclick={manage} title="Let Booth manage these files">Manage</button>
        <button class="link" onclick={() => (showWhy = !showWhy)}>Why?</button>
      {/if}
    {/if}
    {#if askFolder}<div class="why-box"><BoothFolderStep suggested={askFolder.suggested}
      onChosen={() => { askFolder = null; void manage(); }} onCancel={() => (askFolder = null)} /></div>{/if}
    {#if problem}<span class="problem">{problem}</span>{/if}
    {#if showWhy}<div class="why-box"><ManagedWhy /></div>{/if}
  </div>
{/if}

<style>
  .takeover-control { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; font-size: 12px; margin: 4px 0; }
  .badge { font-size: 10px; color: var(--text-subtle); border: 1px solid currentColor; border-radius: 3px; padding: 0 4px; }
  .badge.managed { color: var(--accent); }
  .where { color: var(--text-subtle); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 60%; }
  .muted { color: var(--text-subtle); }
  .problem { color: var(--danger); }
  .why-box { flex-basis: 100%; margin-top: 2px; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .spinner {
    display: inline-block; width: 9px; height: 9px; margin-right: 5px; vertical-align: -1px;
    border: 1.5px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
</style>
