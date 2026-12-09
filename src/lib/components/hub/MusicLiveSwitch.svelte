<script lang="ts">
  /**
   * For a library connected through an export: offer to read it straight
   * from the Music app instead (BOO-259). An export made by hand never
   * updates, and newer Music apps no longer keep one up to date.
   */
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  let { onStart, onSwitched }: { onStart?: () => void; onSwitched?: () => void } = $props();

  let started = $state(false);
  const phase = $derived(musicLibrary.phase);
  const fmt = new Intl.NumberFormat();

  function go() {
    started = true;
    onStart?.();
    void musicLibrary.connect(undefined, () => onSwitched?.(), { live: true });
  }
</script>

<div class="switch">
  {#if started && phase.kind === 'checking'}
    <p role="status">Reading your library from the Music app. The first read can take a few minutes.</p>
  {:else if started && phase.kind === 'importing'}
    <p role="status">Found {fmt.format(phase.trackCount)} tracks. Bringing in what's new…</p>
  {:else if started && phase.kind === 'done'}
    <p role="status" class="good">
      {phase.failed ? 'Switched, but the import hit a problem. booth tries again on its next sync.' : 'booth now reads your library straight from the Music app.'}
    </p>
  {:else}
    {#if started && phase.kind === 'problem'}
      <p role="alert" class="problem">{phase.message ?? 'Something went wrong talking to booth. Try again.'}</p>
    {:else}
      <p>
        booth is reading an exported copy of your library, which the Music app doesn't keep up to date.
        Read it straight from the Music app instead, and tracks you add there show up here on their own.
      </p>
    {/if}
    <button class="button" onclick={go} disabled={musicLibrary.busy}>Read from the Music app</button>
  {/if}
</div>

<style>
  .switch { margin-bottom: 16px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
  .switch p { margin: 0 0 10px; line-height: 1.5; color: var(--text-muted); font-size: 13px; }
  .switch .good, .switch .problem { color: var(--text); }
  .button {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 0 14px;
    border-radius: var(--radius);
    font-weight: 500;
    background: var(--bg-input);
    border: 1px solid var(--border-strong);
    color: var(--text);
  }
  .button:hover:not(:disabled) { border-color: var(--text-subtle); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
