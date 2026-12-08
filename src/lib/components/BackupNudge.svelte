<script lang="ts">
  /**
   * The backup nudge above the library: no backup yet, the last one over a
   * week old, or releases that aren't in it. Dismissed for a day at a time.
   * Held until a sync has brought something in, the same point Your library
   * unlocks its Backups card (BOO-247).
   */
  import { onMount } from 'svelte';
  import { backup } from '$lib/stores/backup.svelte';
  import { explorerState } from '$lib/stores/explorerState.svelte';
  import { hub } from '$lib/stores/hub.svelte';

  const STALE_DAYS = 7;
  const KEY = 'booth.backupNudgeDismissedAt';

  let dismissedAt = $state<number | null>(null);
  onMount(() => {
    try { dismissedAt = Number(localStorage.getItem(KEY)) || null; } catch { dismissedAt = null; }
    void backup.load();
    void hub.load();
  });

  const s = $derived(backup.status);
  const message = $derived.by(() => {
    if (!s || s.running || !hub.summary?.hasLibrary) return null;
    if (!s.destinations.length) return 'Booth isn’t backing up your music yet.';
    const stale = s.daysSince != null && s.daysSince >= STALE_DAYS;
    if (s.lastBackupAt == null) {
      if (!s.releasesNotBackedUp) return null;
      return `${s.destinations.some((d) => d.filesHeld) ? 'The backup hasn’t finished.' : 'Nothing is backed up yet.'} ${s.releasesNotBackedUp.toLocaleString()} release${s.releasesNotBackedUp === 1 ? '' : 's'} to copy.`;
    }
    if (!stale && !s.releasesNotBackedUp) return null;
    const parts = [];
    if (stale) parts.push(`You haven’t backed up in ${s.daysSince} days.`);
    if (s.releasesNotBackedUp) parts.push(`${s.releasesNotBackedUp.toLocaleString()} release${s.releasesNotBackedUp === 1 ? ' isn’t' : 's aren’t'} in any backup.`);
    return parts.join(' ');
  });
  const anyOnline = $derived(!!s?.destinations.some((d) => d.destination.online));
  // Only nag when it matters: never backed up, a week old, or behind.
  const show = $derived(!!message && !(dismissedAt && Date.now() - dismissedAt < 86_400_000));

  function dismiss() {
    dismissedAt = Date.now();
    try { localStorage.setItem(KEY, String(dismissedAt)); } catch { /* per-viewer convenience only */ }
  }
</script>

{#if show}
  <div class="nudge" role="status">
    <span>{message}</span>
    {#if s?.destinations.length && !anyOnline}
      <span class="muted">Connect a backup drive to back up.</span>
    {:else if s?.destinations.length}
      <button class="primary" onclick={async () => { await backup.start(); explorerState.setNav({ section: 'hub', item: 'library' }); }}>Back up now</button>
    {:else}
      <button class="primary" onclick={() => explorerState.setNav({ section: 'hub', item: 'library' })}>Pick a backup drive</button>
    {/if}
    <button class="dismiss" aria-label="Not now" onclick={dismiss}>Not now</button>
  </div>
{/if}

<style>
  .nudge {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    margin: 8px 12px; padding: 8px 12px; border: 1px solid var(--border-strong); border-radius: var(--radius);
    background: var(--bg-raised); font-size: 12px; color: var(--text);
  }
  .nudge span { flex: 1; min-width: 200px; }
  button { font: inherit; font-size: 12px; cursor: pointer; border-radius: var(--radius); padding: 3px 10px; }
  .primary { background: var(--bg-input); border: 1px solid var(--accent); color: var(--accent); }
  .muted { color: var(--text-subtle); flex: 0 0 auto; min-width: 0; }
  .dismiss { background: none; border: 0; color: var(--text-subtle); text-decoration: underline; padding: 0; }
</style>
