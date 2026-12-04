<script lang="ts">
  /**
   * Compare mode's strip: Booth's and rekordbox's tempos, how their grids differ,
   * which one the click follows, and a button to use either as your confirmed grid.
   * Only drawn when the track has a rekordbox grid (the deck hides it otherwise).
   * Dev builds add a row for judging whose grid is right (BOO-211); `dev` is compile-time, so builds drop it.
   */
  import { dev } from '$app/environment';
  import { deck } from '$lib/stores/deck.svelte';
  import type { DeckGrid } from '$lib/deck/types';
  import type { GridComparison } from '$lib/deck/compareGrids';
  import { player } from '$lib/stores/player.svelte';
  import { startClick } from '$lib/deck/click';

  const t = $derived(deck.track);
  const c = $derived(t?.candidates ?? null);

  function differs(cmp: GridComparison): string {
    switch (cmp.diff) {
      case 'agree': return 'Beats line up';
      case 'bar1': return 'Beats line up · bar 1 differs';
      case 'tempo': return 'Tempo differs';
      case 'drift': return 'Beats drift apart';
      case 'half_beat': return 'Half a beat out';
      case 'offset': return `Beats offset by ${Math.round(Math.abs(cmp.medianGapMs))} ms`;
    }
  }

  /** Why Booth has no candidate: not analysed yet, or analysed with no grid found (no steady beat, a mix, failed, no Apple Silicon). */
  const noBooth = $derived(t?.status === 'pending' ? "Booth hasn't analysed this yet" : 'Booth found no grid for this track');

  const notes = $derived.by(() => {
    if (!c) return [];
    const out: string[] = [];
    if (c.comparison) out.push(differs(c.comparison), `${Math.round(c.comparison.aligned * 100)}% of beats line up`);
    if (!c.booth) out.push(noBooth);
    if (c.variableTempo) out.push("rekordbox's tempo changes partway");
    return out;
  });

  /** The confirmed edit is this candidate: picked (or confirmed) from it and still on it. */
  function chosen(g: DeckGrid | null, which: 'booth' | 'rekordbox'): boolean {
    const shown = t?.grid;
    if (!g || !shown || t?.edit !== 'confirmed' || t.editBase !== which) return false;
    if (shown.tempoCenti !== g.tempoCenti || shown.firstBeatInBar !== g.firstBeatInBar) return false;
    // Same first beat, give or take a whole number of beats (an edit may normalise it forward).
    const gap = Math.abs(shown.firstBeatMs - g.firstBeatMs) % g.periodMs;
    return Math.min(gap, g.periodMs - gap) < 0.5;
  }

  /** What the click follows: the picked candidate if the track has it, else the shown grid. */
  const heard = $derived<'shown' | 'booth' | 'rekordbox'>(deck.hear === 'booth' && !c?.booth ? 'shown' : deck.hear);
  const heardGrid = $derived(heard === 'booth' ? c?.booth ?? null : heard === 'rekordbox' ? c?.rekordbox ?? null : t?.grid ?? null);

  // The click lives as long as this strip, the track and the toggle: closing the deck or compare, or changing track, stops it.
  let clickTrack: string | undefined;
  $effect(() => {
    const id = t?.trackId;
    if (id !== clickTrack) { clickTrack = id; deck.click = false; }
  });
  $effect(() => {
    if (!deck.click) return;
    return startClick(() => heardGrid, () => player.preciseTime() * 1000, () => player.isPlaying);
  });
  $effect(() => () => { deck.click = false; });

  // Dev only: the saved verdict for this track, and the buttons that set it.
  type Verdict = 'booth' | 'rekordbox' | 'both_wrong' | 'cant_tell';
  const VERDICTS: { value: Verdict; label: string }[] = [
    { value: 'booth', label: 'Booth right' },
    { value: 'rekordbox', label: 'rekordbox right' },
    { value: 'both_wrong', label: 'Both wrong' },
    { value: 'cant_tell', label: "Can't tell" },
  ];
  let verdict = $state<Verdict | null>(null);
  let verdictNote = $state('');
  $effect(() => {
    const id = t?.trackId;
    verdict = null;
    verdictNote = '';
    if (!dev || !id || !c) return;
    void fetch(`/api/dev/grid-verdicts?track=${encodeURIComponent(id)}`).then((r) => r.json()).then((b) => { if (t?.trackId === id) verdict = b.verdict; });
  });
  async function judge(v: Verdict) {
    const id = t?.trackId;
    if (!id) return;
    const res = await fetch('/api/dev/grid-verdicts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trackId: id, verdict: v }) });
    if (res.ok) verdict = v;
    else verdictNote = 'Not saved: no comparison for this track';
  }
  async function nextTrack() {
    const { trackId } = await fetch('/api/dev/grid-verdicts?next=1').then((r) => r.json());
    if (trackId) void player.loadById(trackId);
    else verdictNote = 'No disagreeing track left to judge';
  }

  const HEAR: { value: typeof deck.hear; label: string }[] = [
    { value: 'shown', label: 'Shown' },
    { value: 'booth', label: "Booth's" },
    { value: 'rekordbox', label: "rekordbox's" },
  ];
</script>

{#if c}
  <div class="compare" role="group" aria-label="Compare grids">
    <span class="tempos">
      {#if c.booth}<span class="who booth">Booth's {c.booth.bpm.toFixed(2)}</span> · {/if}<span class="who rekordbox">rekordbox's {c.rekordbox.bpm.toFixed(2)}</span>
    </span>
    <span class="notes" data-compare-notes>{notes.join(' · ')}</span>
    <span class="hear" role="radiogroup" aria-label="Hear">
      <span class="label">Hear:</span>
      {#each HEAR as h}
        <button type="button" role="radio" aria-checked={heard === h.value} class:on={heard === h.value}
          disabled={h.value === 'booth' && !c.booth} onclick={() => (deck.hear = h.value)}>{h.label}</button>
      {/each}
      <button type="button" class="click" class:on={deck.click} aria-pressed={deck.click}
        onclick={() => (deck.click = !deck.click)} title="Play a click on each beat of the grid you're hearing">Click</button>
    </span>
    <span class="use">
      <button type="button" class:on={chosen(c.booth, 'booth')} aria-pressed={chosen(c.booth, 'booth')}
        disabled={!deck.canEdit || !c.booth} onclick={() => deck.useGrid('booth')}
        title={c.booth ? "Use Booth's grid and mark it confirmed" : noBooth}>Use Booth's</button>
      <button type="button" class:on={chosen(c.rekordbox, 'rekordbox')} aria-pressed={chosen(c.rekordbox, 'rekordbox')}
        disabled={!deck.canEdit} onclick={() => deck.useGrid('rekordbox')}
        title="Use rekordbox's grid and mark it confirmed">Use rekordbox's</button>
    </span>
  </div>
  {#if dev}
    <div class="compare verdicts" role="group" aria-label="Whose grid is right (dev)">
      <span class="label">Whose grid is right?</span>
      {#each VERDICTS as v (v.value)}
        <button type="button" class:on={verdict === v.value} aria-pressed={verdict === v.value} onclick={() => judge(v.value)}>{v.label}</button>
      {/each}
      <button type="button" onclick={nextTrack}>Next disagreeing track</button>
      {#if verdictNote}<span class="label">{verdictNote}</span>{/if}
    </div>
  {/if}
{/if}

<style>
  .compare {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    font-size: 11px;
    color: var(--text-muted);
    white-space: nowrap;
  }
  .verdicts { gap: 4px; margin-top: 4px; }
  .tempos { font-family: var(--font-mono); }
  .who::before {
    content: '';
    display: inline-block;
    width: 8px;
    height: 2px;
    margin-right: 4px;
    vertical-align: middle;
  }
  .who.booth::before { background: var(--wave-compare-booth); }
  .who.rekordbox::before { background: var(--wave-compare-rekordbox); }
  .notes { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .hear, .use { display: flex; align-items: center; gap: 4px; }
  .label { color: var(--text-subtle); }
  button {
    background: transparent;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    height: 18px;
    padding: 0 6px;
    font-size: 11px;
  }
  button:hover:not(:disabled) { color: var(--text); }
  button:disabled { opacity: 0.4; cursor: default; }
  button.on { color: var(--text); border-color: var(--text-muted); background: var(--bg); }
</style>
