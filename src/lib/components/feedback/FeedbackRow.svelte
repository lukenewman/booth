<script lang="ts">
  /** The way to Send feedback from the bottom of Settings (BOO-353); the desktop app also has it in its Help menu. */
  import { feedback } from '$lib/stores/feedback.svelte';

  /** The app-wide shortcuts would take Enter, Space and Tab from the button. */
  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') e.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="feedback" onkeydown={onKeydown}>
  <p>Something wrong, or missing?</p>
  <button onclick={() => void feedback.show()}>Send feedback…</button>
</div>

<style>
  .feedback { display: flex; align-items: center; gap: 18px; max-width: 1080px; padding: 10px 0; border-top: 1px solid var(--border); }
  p { flex: 1; margin: 0; font-size: 13.5px; }
  button { flex: none; padding: 0; border: 0; background: none; color: var(--text-muted); font: inherit; font-size: 12.5px; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
  button:hover { color: var(--text); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
