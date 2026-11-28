<script lang="ts">
  /**
   * A cue's context menu: rename, recolour (hot cues), move to the playhead,
   * delete. Opens at the pointer; Esc or a click outside closes it. Keys typed in
   * the name field never reach the app's shortcuts.
   */
  import { untrack } from 'svelte';
  import { deck } from '$lib/stores/deck.svelte';
  import { HOT_CUE_PALETTE } from '$lib/deck/cuePalette';
  import { cueAt, hotLetter, type CueRef } from '$lib/deck/cueEdit';

  let { at, x, y, onClose }: { at: CueRef; x: number; y: number; onClose: () => void } = $props();
  const cue = $derived(deck.track ? cueAt(deck.track.cues, at) : undefined);
  // Seeded once, when the menu opens: a recolour or a save landing replaces the cue object, and must not wipe what you're typing.
  let name = $state(untrack(() => cue?.name ?? ''));
  const same = (a: [number, number, number] | null, b: [number, number, number] | null) => !!a && !!b && a.every((v, i) => v === b[i]);
  const commitName = () => { if (cue) deck.renameCue(at, name); };
  /** Other actions save the typed name first, so it's never lost to them. */
  const then = (f: () => void) => { commitName(); f(); };
  function onKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Enter') { commitName(); onClose(); }
    if (e.key === 'Escape') onClose();
  }
  $effect(() => {
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.cue-menu')) { commitName(); onClose(); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc); };
  });
</script>

{#if cue}
  <div class="cue-menu" role="menu" style:left="{x}px" style:top="{y}px">
    <div class="head">{cue.num >= 0 ? `Hot cue ${hotLetter(cue.num)}` : 'Memory cue'}</div>
    <!-- svelte-ignore a11y_autofocus -->
    <input class="name" placeholder="Name" maxlength="64" bind:value={name} onkeydown={onKey} autofocus aria-label="Cue name" />
    {#if cue.num >= 0}
      <div class="swatches" role="group" aria-label="Colour">
        <button type="button" class="swatch none" class:on={!cue.rgb} onclick={() => then(() => deck.recolourCue(at, null))} title="No colour" aria-label="No colour"></button>
        {#each HOT_CUE_PALETTE as p (p.code)}
          <button type="button" class="swatch" class:on={same(cue.rgb, p.rgb)} style:background="rgb({p.rgb.join(',')})" onclick={() => then(() => deck.recolourCue(at, p.rgb))} aria-label="Colour {p.code}"></button>
        {/each}
      </div>
    {/if}
    <button type="button" role="menuitem" onclick={(e) => { then(() => deck.moveCueHere(at, e.shiftKey)); onClose(); }} title="Snaps to the beat; ⇧ for exactly here">Move to playhead</button>
    <button type="button" role="menuitem" class="danger" onclick={() => { deck.deleteCue(at); onClose(); }}>Delete</button>
  </div>
{/if}

<style>
  .cue-menu {
    position: fixed; z-index: 50; transform: translateY(-100%);
    display: flex; flex-direction: column; gap: 4px; padding: 8px; min-width: 180px;
    background: var(--bg-raised, var(--bg)); border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.4); font-size: 12px;
  }
  .head { color: var(--text-muted); font-size: 11px; }
  .name { height: 22px; padding: 0 6px; background: var(--bg); color: var(--text); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); }
  .swatches { display: grid; grid-template-columns: repeat(9, 16px); gap: 3px; }
  .swatch { width: 16px; height: 16px; border-radius: 3px; border: 1px solid transparent; padding: 0; }
  .swatch.on { border-color: var(--text); }
  .swatch.none { background: transparent; border-color: var(--border-strong); }
  button[role='menuitem'] { text-align: left; background: transparent; border: 0; color: var(--text); padding: 3px 4px; border-radius: 3px; }
  button[role='menuitem']:hover { background: var(--bg-sunken); }
  .danger { color: var(--warn); }
</style>
