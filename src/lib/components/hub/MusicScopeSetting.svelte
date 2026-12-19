<script lang="ts">
  /**
   * Settings → iTunes: whether the whole library comes in, or only the tracks
   * in some playlists (BOO-324). Switching removes nothing: tracks already in
   * Booth stay while iTunes lists them. A sync runs after each change.
   */
  import { onMount } from 'svelte';
  import PlaylistImportPanel from '../PlaylistImportPanel.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  let { onChanged }: { onChanged?: () => void } = $props();

  type Scope = { kind: 'library' } | { kind: 'playlists'; ids: string[] };
  let scope = $state<Scope | null>(null);
  let choosing = $state(false);
  let note = $state<string | null>(null);
  let problem = $state<string | null>(null);

  async function load() {
    try {
      const res = await fetch('/api/setup/music/scope');
      if (res.ok) scope = await res.json();
    } catch { /* keeps what it showed */ }
  }
  onMount(load);

  /** Read again first: importing a playlist below adds it to the ones that come in. */
  async function choose() {
    note = problem = null;
    await load();
    choosing = true;
  }

  async function save(next: Scope) {
    choosing = false;
    problem = null;
    const saved = await musicLibrary.saveScope(next);
    if (!saved) { problem = 'Booth didn’t answer. Nothing changed.'; return; }
    scope = next;
    note = 'Saved. Syncing…';
    try {
      const res = await fetch('/api/sources/local/sync?fresh', { method: 'POST' });
      note = res.ok
        ? next.kind === 'library' ? 'Your whole library is in.' : 'Synced. New tracks in those playlists come in from now on.'
        : 'Saved, but the sync hit a problem. Booth tries again on its next sync.';
    } catch {
      note = 'Saved. Booth brings it in on its next sync.';
    }
    onChanged?.();
  }
</script>

{#if scope}
  <section class="scope">
    <div class="line"><span class="label">what comes in from iTunes</span></div>
    {#if choosing}
      <PlaylistImportPanel offer scope initial={scope.kind === 'playlists' ? scope.ids : []} onCancel={() => (choosing = false)} onPick={(ids, folders) => void save(ids.length ? { kind: 'playlists', ids: [...folders, ...ids] } : { kind: 'library' })} />
    {:else}
      <p>{scope.kind === 'library' ? 'Your whole library.' : 'Only the tracks in the playlists you picked.'}</p>
      <p class="muted">Changing this never removes anything: tracks already in Booth stay while iTunes has them.</p>
      <div class="actions">
        <button disabled={musicLibrary.busy} onclick={choose}>{scope.kind === 'library' ? 'Only some playlists…' : 'Change playlists…'}</button>
        {#if scope.kind === 'playlists'}<button disabled={musicLibrary.busy} onclick={() => void save({ kind: 'library' })}>Bring in the whole library</button>{/if}
      </div>
    {/if}
    {#if note}<p class="muted" role="status">{note}</p>{/if}
    {#if problem}<p class="error-callout" role="alert">{problem}</p>{/if}
  </section>
{/if}

<style>
  .scope { margin-bottom: 16px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
  .scope p { margin: 0 0 8px; line-height: 1.5; }
  .scope :global(.import) { margin: 0; padding: 0; border: 0; }
  .scope :global(.import .line) { display: none; }
  .label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .line { margin-bottom: 8px; }
  .muted { color: var(--text-muted); font-size: 12px; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  .actions button { height: 28px; padding: 0 12px; border-radius: var(--radius); background: var(--bg-input); border: 1px solid var(--border-strong); color: var(--text); font: inherit; cursor: pointer; }
  .actions button:hover:not(:disabled) { border-color: var(--text-subtle); }
  .actions button:disabled { opacity: 0.5; cursor: default; }
</style>
