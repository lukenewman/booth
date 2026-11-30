<script lang="ts">
  /** Memory cues: "+ at playhead" (M), then each as time and name; click jumps, right-click edits. */
  import { deck } from '$lib/stores/deck.svelte';
  import { memoryCues, type CueRef } from '$lib/deck/cueEdit';

  let { onMenu }: { onMenu: (at: CueRef, x: number, y: number) => void } = $props();
  const list = $derived(memoryCues(deck.track?.cues ?? []));
  const fmt = (t: number) => { const ms = Math.max(0, t); return `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`; };
</script>

<div class="memory" aria-label="Memory cues">
  <button type="button" class="add" disabled={!deck.canEdit} onclick={(e) => deck.addMemoryHere(e.shiftKey)} title="Add a memory cue at the playhead (M; ⇧ for exactly here)">+ Memory</button>
  <div class="list">
    {#each list as c (`${c.ms}:${c.end ?? ''}`)}
      <button
        type="button"
        class="mem"
        onclick={() => deck.jumpTo(c.ms)}
        oncontextmenu={(e) => { if (!deck.canEdit) return; e.preventDefault(); onMenu({ num: -1, ms: c.ms, end: c.end }, e.clientX, e.clientY); }}
        class:loop={c.end !== undefined}
        title={c.end !== undefined ? `Loop ${fmt(c.ms)}–${fmt(c.end)}: jump here (right-click to edit)` : 'Jump here (right-click to edit)'}
      ><span class="t">{#if c.end !== undefined}⟳ {fmt(c.ms)}–{fmt(c.end)}{:else}{fmt(c.ms)}{/if}</span>{#if c.name}<span class="nm">{c.name}</span>{/if}</button>
    {/each}
  </div>
</div>

<style>
  .memory { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
  .add { height: 22px; padding: 0 8px; background: transparent; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); color: var(--text-muted); font-size: 11px; white-space: nowrap; }
  .add:disabled { opacity: 0.4; }
  .list { display: flex; gap: 4px; overflow-x: auto; min-width: 0; scrollbar-width: thin; }
  .mem { height: 22px; display: flex; gap: 4px; align-items: center; padding: 0 6px; background: transparent; border: 1px solid var(--border); border-radius: var(--radius-sm); color: var(--text-muted); font-size: 11px; white-space: nowrap; }
  .mem:hover { color: var(--text); }
  .mem.loop { border-color: rgba(255, 150, 30, .6); }
  .t { font-family: var(--font-mono); }
</style>
