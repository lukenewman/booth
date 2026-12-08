<script lang="ts">
  /**
   * One hub card: coloured title with its icon, an optional badge and gear, the quiet "why" callout, then its rows.
   * On a first run it may be locked (dimmed, at its full size, saying what opens it) or hold the next step (BOO-245).
   */
  import type { Snippet } from 'svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { backup } from '$lib/stores/backup.svelte';
  import { hubLocks, hubNextCard, type HubCardKey } from '$lib/hub';

  export type CardTone = HubCardKey;
  const ICONS: Record<CardTone, string[]> = {
    sources: ['M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z', 'M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6'],
    attention: ['M12 3 2 20h20L12 3z', 'M12 10v4', 'M12 17h.01'],
    backups: ['M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3z', 'm9 12 2 2 4-4'],
    cloud: ['M7 18a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8.5H7z'],
    analysis: ['M3 12h2M7 8v8M11 5v14M15 9v6M19 7v10M21 12h0'],
    files: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z'],
  };

  let {
    tone,
    title,
    why,
    badge = null,
    onGear,
    gearLabel,
    children,
  }: {
    tone: CardTone;
    title: string;
    why: string;
    /** A count or "!", shown only when something needs the user. */
    badge?: string | null;
    onGear?: () => void;
    gearLabel?: string;
    children: Snippet;
  } = $props();

  // Closed for good in this browser (BOO-233); the ⓘ by the title brings it back.
  const showWhy = $derived(hub.showAllWhy || !hub.whyClosed[tone]);

  // Decided only once both the summary and the backup status are in, so a set-up library never flashes locked.
  const hasBackup = $derived(backup.status ? backup.status.destinations.length > 0 : null);
  const lock = $derived(hub.summary && hasBackup !== null ? hubLocks(hub.summary, hasBackup)[tone] : null);
  const current = $derived(!!hub.summary && hasBackup !== null && hubNextCard(hub.summary, hasBackup) === tone);
</script>

<section class="card {tone}" class:locked={!!lock} class:current aria-labelledby="hub-{tone}" inert={!!lock}>
  <header>
    <span class="icon" aria-hidden="true">
      <svg viewBox="0 0 24 24">{#each ICONS[tone] as d (d)}<path {d} />{/each}</svg>
    </span>
    <h2 id="hub-{tone}">{title}</h2>
    {#if badge && !lock}<span class="badge" aria-label={badge === '!' ? 'Needs you' : `${badge} to look at`}>{badge}</span>{/if}
    {#if lock}
      <span class="lock"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>{lock}</span>
    {/if}
    {#if !showWhy && !lock}<button class="info" aria-label="Why {title}?" title="Why {title}?" onclick={() => hub.setWhyClosed(tone, false)}>i</button>{/if}
    {#if onGear && !lock}<button class="gear" aria-label={gearLabel ?? `${title} settings`} onclick={onGear}>⚙</button>{/if}
  </header>
  {#if showWhy}
    <p class="why">{why}<button class="close" aria-label="Close" title="Close" onclick={() => hub.setWhyClosed(tone, true)}>×</button></p>
  {/if}
  {@render children()}
</section>

<style>
  .card {
    --tone: #6f9fd8;
    background: var(--bg);
    border: 1px solid var(--border);
    border-top: 2px solid color-mix(in srgb, var(--tone) 55%, transparent);
    border-radius: 8px;
    padding: 16px 18px;
    min-width: 0;
  }
  .card.current { border-color: var(--accent-border); box-shadow: 0 0 0 1px var(--accent-border); }
  .card.locked > :global(:not(header)), .card.locked header > :not(.lock) { opacity: 0.4; }
  .lock {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    font-size: 12px;
    white-space: nowrap;
  }
  .lock svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .sources { --tone: #6f9fd8; }
  .attention { --tone: #d69a2c; }
  .backups { --tone: #6fbf73; }
  .cloud { --tone: #e08fa3; }
  .analysis { --tone: #4fb3a9; }
  .files { --tone: #a58cf0; }
  header { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .icon {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--tone);
    background: color-mix(in srgb, var(--tone) 14%, transparent);
  }
  .icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  h2 { font-size: 15px; margin: 0; font-weight: 600; color: var(--tone); }
  .badge {
    background: #d69a2c;
    color: #1f1f1d;
    font-size: 11px;
    font-weight: 700;
    border-radius: 999px;
    padding: 0 6px;
    line-height: 17px;
    min-width: 17px;
    text-align: center;
  }
  .info {
    margin-left: auto;
    width: 15px;
    height: 15px;
    padding: 0;
    border: 1px solid var(--text-subtle);
    border-radius: 50%;
    background: transparent;
    color: var(--text-subtle);
    font: 600 10px/13px var(--font);
    cursor: pointer;
  }
  .info:hover { border-color: var(--text-muted); color: var(--text); }
  .info + .gear { margin-left: 4px; }
  .gear {
    margin-left: auto;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-muted);
    font-size: 15px;
    cursor: pointer;
  }
  .gear:hover { background: var(--bg-raised); color: var(--text); }
  .why {
    background: var(--bg-raised);
    border-radius: 4px;
    padding: 8px 28px 8px 30px;
    margin: 0 0 12px;
    color: var(--text-muted);
    font-size: 12.5px;
    line-height: 1.45;
    position: relative;
  }
  .why::before {
    content: 'i';
    position: absolute;
    left: 10px;
    top: 9px;
    width: 13px;
    height: 13px;
    border: 1px solid var(--text-subtle);
    border-radius: 50%;
    font: 600 9px/13px var(--font);
    text-align: center;
    color: var(--text-subtle);
  }
  .close {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-subtle);
    font-size: 15px;
    line-height: 20px;
    cursor: pointer;
  }
  .close:hover { background: var(--bg); color: var(--text); }
</style>
