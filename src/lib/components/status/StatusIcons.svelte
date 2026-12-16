<script lang="ts">
  /**
   * Analysis and Needs attention, at the right end of the title bar (BOO-318).
   * Each icon says where things stand and opens a popover; one is open at a time.
   */
  import { onMount, tick, untrack } from 'svelte';
  import AnalysisPopover from './AnalysisPopover.svelte';
  import AttentionPopover from './AttentionPopover.svelte';
  import { analysis } from '$lib/stores/analysis.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { statusBar, type StatusPopover } from '$lib/stores/statusBar.svelte';
  import { analysisIcon, attentionIcon, type IconView } from '$lib/statusIcons';

  const HUB_POLL_MS = 60_000;

  let root: HTMLElement;
  const buttons = $state<Partial<Record<StatusPopover, HTMLButtonElement>>>({});

  const analysisView = $derived(analysisIcon(analysis.status));
  const attentionView = $derived(attentionIcon(hub.summary?.attention ?? null));

  onMount(() => {
    const stop = analysis.start();
    // Background syncs change what needs attention without the page knowing.
    const refresh = () => void hub.load();
    const timer = setInterval(refresh, HUB_POLL_MS);
    window.addEventListener('focus', refresh);
    return () => {
      stop();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  });

  // A modal closing (a source connected, say) refreshes the icon.
  $effect(() => {
    if (hub.closedCount > 0) untrack(() => void analysis.load());
  });

  /** Close with focus back on the icon, as a modal gives it back to what opened it. */
  function closeToIcon() {
    const which = statusBar.open;
    statusBar.close();
    if (which) buttons[which]?.focus();
  }

  // Capture, so Esc closes the popover and nothing else (the app's own Esc clears the search box).
  $effect(() => {
    if (!statusBar.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeToIcon();
    };
    const onPointer = (e: PointerEvent) => {
      if (!root.contains(e.target as Node)) statusBar.close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  });

  // Tabbing out of the popover closes it, or the next Tab would be the app's with the popover still up.
  function onFocusOut(e: FocusEvent) {
    if (statusBar.open && e.relatedTarget && !root.contains(e.relatedTarget as Node)) statusBar.close();
  }

  const focusOnOpen = (el: HTMLElement) => { void tick().then(() => el.focus({ preventScroll: true })); };
</script>

{#snippet icon(which: StatusPopover, view: IconView, paths: string[])}
  <button
    bind:this={buttons[which]}
    class="icon {which} {view.tone}"
    class:open={statusBar.open === which}
    aria-label={view.spoken}
    title={statusBar.open === which ? null : view.spoken}
    aria-haspopup="dialog"
    aria-expanded={statusBar.open === which}
    onclick={() => statusBar.toggle(which)}
  >
    <span class="glyph" aria-hidden="true">
      <svg viewBox="0 0 24 24">{#each paths as d (d)}<path {d} />{/each}</svg>
      {#if view.mark}<b class="mark">!</b>{/if}
    </span>
    {#if view.text}<span class="text">{view.text}</span>{/if}
  </button>
{/snippet}

<div class="status" bind:this={root} onfocusout={onFocusOut}>
  <div class="slot">
    {@render icon('analysis', analysisView, ['M3 12h2M7 8v8M11 5v14M15 9v6M19 7v10M21 12h0'])}
    {#if statusBar.open === 'analysis'}
      <div class="popover analysis" role="dialog" aria-label="Analysis" data-card="Analysis" tabindex="-1" use:focusOnOpen>
        <AnalysisPopover />
      </div>
    {/if}
  </div>
  <div class="slot">
    {@render icon('attention', attentionView, ['M12 3 2 20h20L12 3z', 'M12 10v4', 'M12 17h.01'])}
    {#if statusBar.open === 'attention'}
      <div class="popover attention" role="dialog" aria-label="Needs attention" data-card="Needs attention" tabindex="-1" use:focusOnOpen>
        <AttentionPopover />
      </div>
    {/if}
  </div>
</div>

<style>
  .status { display: flex; align-items: center; gap: 2px; margin-left: var(--space-2); -webkit-app-region: no-drag; }
  .slot { position: relative; display: flex; }
  .icon {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 26px;
    padding: 0 7px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    -webkit-app-region: no-drag;
  }
  .icon:hover, .icon.open { background: var(--bg-raised); color: var(--text); }
  .icon:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .icon.analysis.running { color: #4fb3a9; }
  .icon.attention.needs { color: var(--warn); }
  .glyph { position: relative; display: flex; }
  svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .mark {
    position: absolute;
    top: -4px;
    right: -4px;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--warn);
    color: #1f1f1d;
    font-size: 9px;
    font-weight: 700;
    line-height: 11px;
    text-align: center;
  }
  .popover {
    --tone: #4fb3a9;
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: 360px;
    max-height: calc(100vh - var(--titlebar-h) - 24px);
    overflow-y: auto;
    padding: 14px 16px;
    background: var(--bg);
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
    cursor: default;
    user-select: text;
    -webkit-app-region: no-drag;
  }
  .popover:focus { outline: none; }
  .popover.attention { --tone: #d69a2c; }
  .popover :global(h2) { font-size: 14px; margin: 0; font-weight: 600; color: var(--tone); }
</style>
