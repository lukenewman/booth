<script lang="ts">
  /**
   * One hub row: a status mark (✓ done, ! needs you, → current step, ○ later,
   * + not connected), one sentence with an optional small second line, and at
   * most one action (plus a gear on connected sources).
   */
  import type { Snippet } from 'svelte';

  export type RowMark = 'done' | 'needs' | 'current' | 'later' | 'add';
  const GLYPH: Record<RowMark, string> = { done: '✓', needs: '!', current: '→', later: '○', add: '+' };

  let {
    mark,
    text,
    when = null,
    small = null,
    dim = false,
    highlight = false,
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
    dim?: boolean;
    highlight?: boolean;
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
  <span class="mark {mark}" aria-hidden="true">{GLYPH[mark]}</span>
  <span class="t">
    <span class="sentence">{text}{#if when}<span class="when">{when}</span>{/if}</span>
    {#if small}<small>{small}</small>{/if}
    {#if progress}
      <span class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={progress.max} aria-valuenow={progress.value}>
        <i style:width="{Math.min(100, (progress.value / Math.max(1, progress.max)) * 100)}%"></i>
      </span>
    {/if}
    {#if note}<small class="note">{note}</small>{/if}
  </span>
{/snippet}

<li class="row" class:dim class:current={highlight}>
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
  .mark.later, .mark.add { color: var(--text-subtle); }
  .t { flex: 1; min-width: 0; }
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
  .acts :global(.hub-gear:hover) { background: var(--bg-raised); color: var(--text); }
</style>
