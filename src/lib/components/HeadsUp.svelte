<script lang="ts">
  /** Something to know before it happens, like a macOS prompt: not an error (that's .error-callout), but easy to miss as plain text. */
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();
</script>

<div class="heads-up" role="note">
  <span class="mark" aria-hidden="true">!</span>
  <p>{@render children()}</p>
</div>

<style>
  .heads-up { display: flex; gap: 10px; align-items: flex-start; margin: 12px 0 14px; padding: 10px 12px; text-align: left; background: color-mix(in srgb, var(--accent) 10%, transparent); border: 1px solid var(--accent-border); border-radius: var(--radius); }
  .mark { flex: none; width: 18px; height: 18px; margin-top: 1px; border-radius: 50%; background: var(--accent); color: var(--bg-sunken); font-size: 12px; font-weight: 700; line-height: 18px; text-align: center; }
  .heads-up p { margin: 0; color: var(--text); font-size: 13px; line-height: 1.5; }
</style>
