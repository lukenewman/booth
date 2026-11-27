<script lang="ts">
  /**
   * The player bar opened up: a tall waveform scrolling under a fixed playhead,
   * the whole-track overview under it, beat and bar lines, and cues as flags.
   * Sits in the shell's column just above the bar, so the list above stays
   * usable and simply gets shorter.
   */
  import { player } from '$lib/stores/player.svelte';
  import { deck } from '$lib/stores/deck.svelte';
  import WaveCanvas from './WaveCanvas.svelte';
  import GridControls from './GridControls.svelte';

  const DECK_H = '236px';

  const shown = $derived(deck.available && deck.open && !!player.nowPlaying);

  // The recording pill floats over the bottom of the window; it lifts by this.
  $effect(() => {
    document.documentElement.style.setProperty('--deck-h', shown ? DECK_H : '0px');
    return () => document.documentElement.style.setProperty('--deck-h', '0px');
  });

  const t = $derived(deck.track);
  /** The status line, as parts; "grid unsure" is a flag, drawn in the warning colour. */
  const status = $derived.by((): { text: string; unsure?: boolean }[] => {
    if (!t) return [{ text: 'Loading…' }];
    const parts: { text: string; unsure?: boolean }[] = [];
    if (t.grid && (t.status === 'ok' || t.status === 'no_pulse' || t.status === 'no_grid')) {
      const whose = t.grid.source === 'edit'
        ? t.edit === 'confirmed' ? `confirmed ${t.base?.source === 'rekordbox' ? "rekordbox's" : "Booth's"} grid` : 'your grid'
        : t.grid.source === 'booth' ? "Booth's grid" : "rekordbox's grid";
      parts.push({ text: `${t.grid.bpm.toFixed(2)} BPM · ${whose}` });
      if (t.gridUnsure) parts.push({ text: 'grid unsure', unsure: true });
    } else {
      parts.push({ text: (() => {
        switch (t.status) {
          case 'ok': return 'No beat grid';
          case 'pending': return 'Analysing…';
          case 'no_pulse': return 'No steady beat: waveform only';
          case 'no_grid': return 'No beat grid on this Mac (needs Apple Silicon)';
          case 'mix': return 'DJ mix: not analysed';
          case 'failed': return "Couldn't analyse this file";
          case 'missing': return 'File not found';
          case 'no_file': return 'No audio file for this track';
        }
      })() });
    }
    if (t.cueSource === 'rekordbox') parts.push({ text: `${t.cues.length} ${t.cues.length === 1 ? 'cue' : 'cues'} from rekordbox` });
    if (deck.saveError) parts.push({ text: "couldn't save", unsure: true });
    return parts;
  });

  // Walking a list with ↑/↓ moves focus between rows; the open deck loads the
  // focused row's track, paused, once focus settles. One rule for every list.
  // Only focus that an arrow key moved: a click or a drag also focuses a row,
  // and selecting a row mustn't stop what's playing.
  const FOLLOW_MS = 250;
  const ARROW_WINDOW_MS = 150;
  $effect(() => {
    if (!shown) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let arrowAt = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') arrowAt = performance.now();
    };
    const onFocus = (e: FocusEvent) => {
      if (performance.now() - arrowAt > ARROW_WINDOW_MS) return;
      const id = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
      if (timer) clearTimeout(timer);
      if (!id || id === player.nowPlaying?.trackId) return;
      // Checked again when it fires: a double-click plays the row in the meantime, and that must not be paused.
      timer = setTimeout(() => {
        if (id !== player.nowPlaying?.trackId) player.loadById(id, { paused: true });
      }, FOLLOW_MS);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus);
      if (timer) clearTimeout(timer);
    };
  });

  const zoomLabel = $derived(deck.spanMs >= 1000 ? `${deck.spanMs / 1000} s` : `${deck.spanMs} ms`);
  const seek = (ms: number) => player.seekTo(ms / 1000);
</script>

{#if shown && player.nowPlaying}
  <section class="deck" style:height={DECK_H} aria-label="Track deck">
    <header>
      <div class="what">
        <span class="title">{player.nowPlaying.title}</span>
        <span class="artist">{player.nowPlaying.artist}</span>
      </div>
      <span class="status" class:busy={t?.status === 'pending'} data-status={t?.status ?? 'loading'}>{#each status as p, i}{#if i} · {/if}{#if p.unsure}<span data-unsure>{p.text}</span>{:else}{p.text}{/if}{/each}</span>
      <button class="close" type="button" onclick={() => deck.toggle()} aria-label="Close deck" title="Close deck (D)">⌄</button>
    </header>
    <WaveCanvas mode="scroll" wave={deck.wave} track={t} heightPx={120} spanMs={deck.spanMs} onSeek={seek} />
    <WaveCanvas mode="overview" wave={deck.wave} track={t} heightPx={26} onSeek={seek} />
    <footer>
      <div class="zoom">
        <button type="button" onclick={() => deck.zoomOut()} aria-label="Zoom out">−</button>
        <span class="zoom-value">{zoomLabel}</span>
        <button type="button" onclick={() => deck.zoomIn()} aria-label="Zoom in">+</button>
      </div>
      <GridControls />
    </footer>
  </section>
{/if}

<style>
  .deck {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 16px;
    background: var(--bg-sunken);
    border-top: 1px solid var(--border-strong);
    flex-shrink: 0;
  }
  header {
    display: flex;
    align-items: baseline;
    gap: 12px;
    min-width: 0;
  }
  .what { display: flex; gap: 8px; align-items: baseline; min-width: 0; flex: 1; overflow: hidden; }
  .title { font-size: 13px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .artist { font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .status {
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--text-muted);
    white-space: nowrap;
  }
  .status.busy::before {
    content: '';
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 6px;
    border: 1.5px solid var(--text-subtle);
    border-top-color: transparent;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  .close {
    background: transparent;
    border: 0;
    color: var(--text-muted);
    font-size: 16px;
    line-height: 1;
    padding: 0 4px;
  }
  .close:hover { color: var(--text); }
  footer {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 11px;
    color: var(--text-subtle);
  }
  .zoom { display: flex; align-items: center; gap: 6px; }
  .zoom button {
    background: transparent;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    width: 20px;
    height: 18px;
    line-height: 1;
    padding: 0;
  }
  .zoom button:hover { color: var(--text); }
  .zoom-value { font-family: var(--font-mono); min-width: 44px; text-align: center; color: var(--text-muted); }
  [data-unsure] { color: var(--warn); }
</style>
