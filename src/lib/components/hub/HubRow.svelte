<script lang="ts">
  /**
   * One hub row: a status mark (✓ done, ! needs you, → current step, ○ later,
   * + not connected), one sentence with an optional small second line, and at
   * most one action (plus a gear on connected sources).
   */
  import type { Snippet } from 'svelte';

  export type RowMark = 'done' | 'needs' | 'current' | 'later' | 'add' | 'drop' | 'folder';
  const GLYPH: Record<RowMark, string> = { done: '✓', needs: '!', current: '→', later: '○', add: '+', drop: '', folder: '' };

  /** What kind of place the row is, drawn before its sentence (backup locations). */
  export type RowPlace = 'folder' | 'drive' | 'cloud';
  const PLACE: Record<RowPlace, string[]> = {
    folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    drive: ['M22 12H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z', 'M6 16h.01', 'M10 16h.01'],
    cloud: ['M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9z'],
  };

  let {
    mark,
    text,
    when = null,
    small = null,
    place = null,
    tip = null,
    dim = false,
    highlight = false,
    apart = false,
    progress = null,
    note = null,
    onClick,
    action,
  }: {
    mark: RowMark;
    text: string;
    /** Small grey text beside the sentence ("synced 16:05"). */
    when?: string | null;
    small?: string | null;
    place?: RowPlace | null;
    /** Hover text for the sentence (a backup's full path). */
    tip?: string | null;
    dim?: boolean;
    highlight?: boolean;
    /** A stronger line under the row, setting it off from the rows below. */
    apart?: boolean;
    /** A thin bar under the text (Your files' managed releases). */
    progress?: { value: number; max: number } | null;
    /** Small grey text under the bar ("Fine to quit Booth…"). */
    note?: string | null;
    /** Makes the whole row a link. */
    onClick?: () => void;
    action?: Snippet;
  } = $props();
</script>

{#snippet content()}
  <span class="mark {mark}" aria-hidden="true">{#if mark === 'drop' || mark === 'folder'}<svg class="drop-mark" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />{#if mark === 'drop'}<path d="M12 10v5" /><path d="m9.5 12.5 2.5 2.5 2.5-2.5" />{/if}</svg>{:else}{GLYPH[mark]}{/if}</span>
  <span class="t">
    <span class="sentence" title={tip}>{#if place}<svg class="place" viewBox="0 0 24 24" aria-hidden="true">{#each PLACE[place] as d (d)}<path {d} />{/each}</svg>{/if}{text}{#if when}<span class="when">{when}</span>{/if}</span>
    {#if small}<small>{small}</small>{/if}
    {#if progress}
      <span class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={progress.max} aria-valuenow={progress.value}>
        <i style:width="{Math.min(100, (progress.value / Math.max(1, progress.max)) * 100)}%"></i>
      </span>
    {/if}
    {#if note}<small class="note">{note}</small>{/if}
  </span>
{/snippet}

<li class="row" class:dim class:current={highlight} class:apart>
  {#if onClick}
    <button class="whole" onclick={onClick}>{@render content()}<span class="go" aria-hidden="true">›</span></button>
  {:else}
    {@render content()}
    {#if action}<span class="acts">{@render action()}</span>{/if}
  {/if}
</li>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
    font-size: 13.5px;
    list-style: none;
  }
  .row:last-child { border-bottom: 0; }
  .whole {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    padding: 0;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .whole:hover .sentence { text-decoration: underline; text-decoration-color: var(--text-subtle); }
  .go { color: var(--text-subtle); font-size: 16px; }
  .mark { width: 18px; text-align: center; flex-shrink: 0; }
  .mark.done { color: var(--ok, #6fbf73); }
  .mark.needs { color: var(--warn, #d69a2c); font-weight: 700; }
  .mark.current { color: var(--accent); }
  .mark.drop, .mark.folder { color: var(--text-muted); }
  .drop-mark { width: 16px; height: 16px; vertical-align: -3px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .row.apart { border-bottom-color: var(--border-strong); margin-bottom: 4px; }
  .mark.later, .mark.add { color: var(--text-subtle); }
  .t { flex: 1; min-width: 0; }
  .place { width: 14px; height: 14px; margin-right: 6px; vertical-align: -2px; fill: none; stroke: var(--text-muted); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .t small { display: block; color: var(--text-subtle); font-size: 12px; }
  .t small.note { margin-top: 4px; }
  .bar { display: block; height: 4px; background: var(--bg-input); border-radius: 2px; overflow: hidden; margin-top: 6px; }
  .bar i { display: block; height: 100%; background: var(--accent); }
  .when { color: var(--text-subtle); font-size: 12px; margin-left: 6px; }
  .row.dim .sentence { color: var(--text-muted); }
  .row.current {
    background: var(--accent-bg);
    border: 1px solid var(--accent-border);
    border-radius: 6px;
    padding: 10px 12px;
    margin: 4px -13px;
  }
  .acts { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .acts :global(.hub-when) { color: var(--text-subtle); font-size: 12px; margin-right: 6px; white-space: nowrap; }
  .acts :global(.hub-btn) {
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 3px 9px;
    font: inherit;
    font-size: 12px;
    color: var(--text);
    background: var(--bg-raised);
    cursor: pointer;
    white-space: nowrap;
  }
  .acts :global(.hub-btn:hover:not(:disabled)) { border-color: var(--text-subtle); }
  .acts :global(.hub-btn:disabled) { opacity: 0.55; cursor: default; }
  .acts :global(.hub-btn.primary) { background: var(--accent); border-color: var(--accent); color: #1c1830; font-weight: 600; }
  .acts :global(.hub-gear) {
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-muted);
    font-size: 15px;
    cursor: pointer;
  }
  .acts :global(.hub-gear:hover:not(:disabled)) { background: var(--bg-raised); color: var(--text); }
  .acts :global(.hub-gear:disabled) { opacity: 0.45; cursor: default; }
  .acts :global(.hub-gear svg) { width: 14px; height: 14px; vertical-align: -2px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
</style>
