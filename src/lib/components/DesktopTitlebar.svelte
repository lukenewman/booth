<script lang="ts">
  /**
   * The desktop app's title bar (the window's own is hidden): a drag handle
   * around the traffic lights, with the status icons at its right end. When an
   * update has downloaded it also carries a quiet "Restart to Update" callout,
   * Zed-style, instead of a dialog. A browser gets the same bar for the icons
   * (`browser`), where there is no window to drag and nothing to update.
   */
  import { onMount } from 'svelte';
  import StatusIcons from './status/StatusIcons.svelte';
  import { statusBar } from '$lib/stores/statusBar.svelte';

  let { browser = false }: { browser?: boolean } = $props();

  const POLL_MS = 60_000;

  let pending = $state<string | null>(null);
  let dismissed = $state<string | null>(null);
  let restarting = $state(false);

  async function poll() {
    try {
      const res = await fetch('/api/desktop/update');
      if (res.ok) pending = (await res.json()).version;
    } catch {
      // Server going away mid-restart, or a blip; the next poll catches up.
    }
  }

  async function restart() {
    restarting = true;
    try {
      const res = await fetch('/api/desktop/update', { method: 'POST' });
      if (!res.ok) restarting = false;
    } catch {
      // The app quitting under the request is the success case.
    }
  }

  /** Native title bars zoom (or minimize) on double-click; the page has to ask. */
  function onDoubleClick(e: MouseEvent) {
    if ((e.target as HTMLElement).closest('.callout, .status')) return;
    void fetch('/api/desktop/titlebar', { method: 'POST' });
  }

  // The app's Space, Enter and Tab shortcuts would cancel those keys on the bar's buttons; with a popover open, no key is the app's.
  function onKeydown(e: KeyboardEvent) {
    if (statusBar.open || e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') e.stopPropagation();
  }

  onMount(() => {
    if (browser) {
      // Gives the page the same 38px the desktop app's mark does (app.css).
      document.documentElement.setAttribute('data-titlebar', '');
      return () => document.documentElement.removeAttribute('data-titlebar');
    }
    void poll();
    const timer = setInterval(poll, POLL_MS);
    // "Check for Updates…" ends in a native dialog pointing at this button;
    // closing it refocuses the window, so ask then rather than up to a minute later (BOO-250).
    const onFocus = () => void poll();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="titlebar" class:window={!browser} ondblclick={browser ? undefined : onDoubleClick} onkeydown={onKeydown}>
  <span class="title">booth</span>
  {#if pending && dismissed !== pending}
    <div class="callout" title="booth {pending} has downloaded">
      <button class="restart" onclick={restart} disabled={restarting}>
        {restarting ? 'Restarting…' : 'Restart to Update'}
      </button>
      <button class="dismiss" onclick={() => (dismissed = pending)} aria-label="Dismiss until next launch">×</button>
    </div>
  {/if}
  {#if statusBar.available}<StatusIcons />{/if}
</div>

<style>
  .titlebar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: var(--titlebar-h);
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 0 var(--space-3);
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    user-select: none;
  }
  /* The whole strip moves the window, like a native title bar. */
  .titlebar.window { -webkit-app-region: drag; }
  .title {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    font-size: 13px;
    font-weight: 600;
    color: var(--text-muted);
    pointer-events: none;
  }
  .callout {
    display: flex;
    align-items: center;
    height: 24px;
    border: 1px solid var(--accent-border);
    background: var(--accent-bg);
    border-radius: var(--radius-sm);
    -webkit-app-region: no-drag;
  }
  .callout button {
    background: none;
    border: 0;
    font-size: 12px;
    cursor: pointer;
    height: 100%;
    padding: 0 var(--space-2);
  }
  .restart { color: var(--accent-strong); }
  .restart:hover:not(:disabled) { color: var(--text); }
  .restart:disabled { cursor: default; color: var(--text-muted); }
  .callout .dismiss {
    color: var(--text-muted);
    border-left: 1px solid var(--accent-border);
  }
  .dismiss:hover { color: var(--text); }
</style>
