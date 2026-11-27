<script lang="ts">
  /** Hot cues A–H. An empty pad sets a cue at the playhead (snapped; ⇧ for exact); a set one jumps; right-click edits. Keys 1–8 do the same. */
  import { deck } from '$lib/stores/deck.svelte';
  import { hotCue, hotLetter, type CueRef } from '$lib/deck/cueEdit';

  let { onMenu }: { onMenu: (at: CueRef, x: number, y: number) => void } = $props();
  const cues = $derived(deck.track?.cues ?? []);
  const off = $derived(!deck.canEdit);
  const colour = (rgb: [number, number, number] | null) => (rgb ? `rgb(${rgb.join(',')})` : 'var(--cue-default, #28e214)');
  // rekordbox's cue at the very start shows a hair before zero here: call it 0:00.
  const fmt = (t: number) => { const ms = Math.max(0, t); return `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`; };
</script>

<div class="pads" role="group" aria-label="Hot cues">
  {#each Array(8) as _, n}
    {@const c = hotCue(cues, n)}
    <button
      type="button"
      class="pad"
      class:set={!!c}
      style:--c={c ? colour(c.rgb) : undefined}
      disabled={!c && off}
      onclick={(e) => deck.hotCue(n, e.shiftKey)}
      oncontextmenu={(e) => { if (!c || off) return; e.preventDefault(); onMenu({ num: n, ms: c.ms }, e.clientX, e.clientY); }}
      title={c ? `${hotLetter(n)}${c.name ? ` · ${c.name}` : ''} · ${fmt(c.ms)} (${n + 1}; right-click to edit)` : `Set ${hotLetter(n)} at the playhead (${n + 1}; ⇧ for exactly here)`}
      aria-label={c ? `Jump to hot cue ${hotLetter(n)}` : `Set hot cue ${hotLetter(n)}`}
    >
      <span class="letter">{hotLetter(n)}</span>{#if c?.name}<span class="nm">{c.name}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .pads { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4px; flex: 1; min-width: 0; }
  .pad {
    height: 22px; display: flex; align-items: center; gap: 4px; padding: 0 6px; min-width: 0;
    background: transparent; border: 1px dashed var(--border-strong); border-radius: var(--radius-sm);
    color: var(--text-subtle); font-size: 11px;
  }
  .pad.set { border-style: solid; border-color: var(--c); background: color-mix(in srgb, var(--c) 22%, transparent); color: var(--text); }
  .pad:disabled { opacity: 0.4; }
  .letter { font-family: var(--font-mono); font-weight: 600; }
  .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
