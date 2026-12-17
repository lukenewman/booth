<script lang="ts">
  /** What this part of Booth is for, the first time a new DJ opens it (BOO-252). Dismissed once, it's gone for good. */
  import type { NoteKey } from '$lib/firstRun';
  import { firstRun } from '$lib/stores/firstRun.svelte';

  let { note }: { note: NoteKey } = $props();

  const SAYS: Record<NoteKey, string> = {
    gig: 'A gig is a set you’re planning. Put records in the crate, then pull tracks from them into your running order.',
    stick: 'Booth can export tracks for performance on CDJs/XDJs. Choose which playlists you’d like, then press Sync. Sync again whenever they change.',
    settings: 'Where your music comes from and where it’s backed up. Try adding a backup drive.',
    intake: 'New releases wait here for you to vet them. You can mark them vetted without adding any notes if you’d like.',
  };

  /** The app-wide shortcuts would take Enter, Space and Tab from the button. */
  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') e.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="note" aria-label="Tip" onkeydown={onKeydown}>
  <p>{SAYS[note]}</p>
  <button onclick={() => void firstRun.dismiss(note)}>Got it</button>
</aside>

<style>
  .note { flex: none; display: flex; align-items: center; gap: 14px; padding: 8px 14px; background: var(--accent-bg); border-bottom: 1px solid var(--accent-border); font-size: 13px; }
  p { flex: 1; min-width: 0; margin: 0; line-height: 1.45; }
  button { flex: none; height: 24px; padding: 0 10px; background: none; border: 1px solid var(--accent-border); border-radius: var(--radius-sm); color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
