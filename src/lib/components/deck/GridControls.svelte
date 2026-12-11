<script lang="ts">
  /**
   * The deck's grid controls: nudge, halve/double, a typed BPM, bar 1 at the
   * playhead, confirm, throw the edit away, undo. Every change shows at once
   * and saves after a pause (the deck store).
   */
  import { deck } from '$lib/stores/deck.svelte';

  const t = $derived(deck.track);
  const off = $derived(!deck.canEdit);
  const reason = $derived.by(() => {
    if (!t) return 'Loading…';
    if (deck.canEdit) return undefined;
    switch (t.status) {
      case 'missing': return 'File not found';
      case 'pending': return 'Analysing…';
      case 'no_file': return 'No audio file for this track';
      case 'mix': return 'DJ mix: not analysed';
      case 'failed': return "Couldn't analyse this file";
      default: return 'No waveform yet';
    }
  });
  const revertLabel = $derived(t?.base?.source === 'rekordbox' ? "rekordbox's" : t?.base ? "Booth's" : 'Remove grid');
  const revertTitle = $derived(t?.base ? `Back to ${revertLabel} grid` : 'Remove your grid');

  // The BPM field shows the grid's tempo until you type; Enter applies and lets go of the field, Esc or blur restores.
  let draft = $state<string | null>(null);
  let invalid = $state(false);
  const shownBpm = $derived(t?.grid ? t.grid.bpm.toFixed(2) : '');
  function onBpmKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (draft === null) { (e.currentTarget as HTMLInputElement).blur(); return; }
      if (deck.setBpm(Number(draft.replace(',', '.')))) {
        draft = null;
        invalid = false;
        (e.currentTarget as HTMLInputElement).blur();
      }
      else invalid = true;
    } else if (e.key === 'Escape') {
      draft = null;
      invalid = false;
      (e.currentTarget as HTMLInputElement).blur();
    }
  }
  const nudge = (e: MouseEvent, dir: 1 | -1) => deck.nudge(dir * (e.shiftKey ? 10 : 1), false);
</script>

<div class="grid-controls" title={reason}>
  <button type="button" disabled={off || !t?.grid} onclick={(e) => nudge(e, -1)} title="Nudge grid earlier (,  ⇧ for 10 ms)" aria-label="Nudge grid earlier">‹</button>
  <button type="button" disabled={off || !t?.grid} onclick={(e) => nudge(e, 1)} title="Nudge grid later (.  ⇧ for 10 ms)" aria-label="Nudge grid later">›</button>
  <button type="button" disabled={off || !t?.grid} onclick={() => deck.halve()} title="Halve the tempo">½</button>
  <button type="button" disabled={off || !t?.grid} onclick={() => deck.double()} title="Double the tempo">×2</button>
  <input
    class="bpm"
    class:invalid
    inputmode="decimal"
    size="6"
    placeholder="BPM"
    aria-label="Grid BPM"
    title="Type a BPM and press Enter"
    disabled={off}
    value={draft ?? shownBpm}
    oninput={(e) => { draft = e.currentTarget.value; invalid = false; }}
    onkeydown={onBpmKey}
    onblur={() => { draft = null; invalid = false; }}
  />
  <button type="button" class="text" disabled={off || !t?.grid} onclick={() => deck.barOneHere()} title="Put bar 1 at the playhead">
    <span class="icon">⊢1</span><span class="label">Bar 1 here</span>
  </button>
  {#if !t?.edit}
    <button type="button" class="text" disabled={off || !t?.grid} onclick={() => deck.confirm()} title="Grid looks right">
      <span class="icon">✓</span><span class="label">Grid looks right</span>
    </button>
  {:else}
    {#if t.edit === 'confirmed'}<span class="confirmed" title="You confirmed this grid">✓ <span class="label">Confirmed</span></span>{/if}
    <button type="button" class="text" disabled={off} onclick={() => deck.revert()} title={revertTitle}>
      ↺ <span class="label">{revertLabel}</span>
    </button>
  {/if}
  <button type="button" class="text" disabled={off || !deck.canUndo} onclick={() => deck.undo()} title="Undo the last grid change (⌘Z)">Undo</button>
</div>

<style>
  .grid-controls { display: flex; align-items: center; gap: 4px; min-width: 0; white-space: nowrap; }
  button {
    background: transparent;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    min-width: 20px;
    height: 18px;
    line-height: 1;
    padding: 0 4px;
    font-size: 11px;
    font-family: var(--font-mono);
  }
  button:hover:not(:disabled) { color: var(--text); }
  button:disabled { opacity: 0.4; cursor: default; }
  .text { font-family: inherit; }
  .icon { display: none; }
  .bpm {
    width: 56px;
    height: 18px;
    padding: 0 4px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    text-align: right;
  }
  .bpm.invalid { border-color: var(--warn); }
  .bpm:disabled { opacity: 0.4; }
  .confirmed { color: var(--text-muted); font-size: 11px; padding: 0 2px; }
  @media (max-width: 760px) {
    .icon { display: inline; }
    .label { display: none; }
  }
</style>
