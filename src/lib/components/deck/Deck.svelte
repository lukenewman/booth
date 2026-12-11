<script lang="ts">
  /**
   * The player bar opened up: a tall waveform scrolling under a fixed playhead,
   * the whole-track overview under it, beat and bar lines, cues as flags, and
   * the hot cue pads and memory cues under them.
   * Sits in the shell's column just above the bar, so the list above stays
   * usable and simply gets shorter.
   */
  import { player } from '$lib/stores/player.svelte';
  import { deck } from '$lib/stores/deck.svelte';
  import { formatBpm } from '$lib/bpm';
  import WaveCanvas from './WaveCanvas.svelte';
  import GridControls from './GridControls.svelte';
  import CuePads from './CuePads.svelte';
  import MemoryCues from './MemoryCues.svelte';
  import CueMenu from './CueMenu.svelte';
  import CompareGrids from './CompareGrids.svelte';
  import { prepSummary } from '$lib/deck/prep';
  import type { CueRef } from '$lib/deck/cueEdit';

  const shown = $derived(deck.available && deck.open && !!player.nowPlaying);
  /** Compare mode's strip shows only for a track with a rekordbox grid. */
  const comparing = $derived(deck.compare && !!deck.track?.candidates);
  // The compare strip is one more line.
  const DECK_H = $derived(comparing ? '296px' : '272px');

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
        ? t.edit === 'confirmed' ? `confirmed ${t.editBase === 'rekordbox' ? "rekordbox's" : "Booth's"} grid` : 'your grid'
        : t.grid.source === 'booth' ? "Booth's grid" : "rekordbox's grid";
      parts.push({ text: `${formatBpm(t.grid.bpm)} BPM · ${whose}` });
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
    if (t.cueSource === 'rekordbox' && t.cues.length) parts.push({ text: `${t.cues.length} ${t.cues.length === 1 ? 'cue' : 'cues'} from rekordbox` });
    if (t.cueSource === 'player' && t.cues.length) parts.push({ text: `${t.cues.length} ${t.cues.length === 1 ? 'cue' : 'cues'} set on a player` });
    // What's missing before it's gig-ready (grid unsure, no cues…); nothing while it's still analysing.
    if (t.prep && !t.prep.ready && !t.prep.analysing) parts.push({ text: prepSummary(t.prep), unsure: true });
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

  let menu = $state<{ at: CueRef; x: number; y: number } | null>(null);
  const openMenu = (at: CueRef, x: number, y: number) => (menu = { at, x, y });
  // A menu belongs to the track it was opened on. Derived, so a save landing
  // (a new track object, same track) doesn't close it.
  const menuTrack = $derived(deck.track?.trackId);
  $effect(() => {
    void menuTrack;
    menu = null;
  });

  // Saves still waiting go out when the page is hidden or closed (BOO-157).
  $effect(() => {
    const hide = () => deck.flushNow();
    const onVisibility = () => { if (document.visibilityState === 'hidden') hide(); };
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', onVisibility);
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
      <span class="status" class:busy={t?.status === 'pending'} data-status={t?.status ?? 'loading'}>{#each status as p, i}{#if i}{' · '}{/if}{#if p.unsure}<span data-unsure>{p.text}</span>{:else}{p.text}{/if}{/each}</span>
      {#if t?.prep}
        <button type="button" class="ready" class:on={t.prep.ready} disabled={!t.fileId || deck.readyBusy}
          onclick={() => deck.toggleReady()} aria-pressed={t.prep.marked}
          title={t.prep.marked ? 'You marked this ready. Click to unmark.' : t.prep.ready ? 'Ready: grid checked and has a cue. Mark it to keep it ready whatever changes.' : 'Mark ready anyway'}>
          {t.prep.marked ? '✓ Marked ready' : t.prep.ready ? '✓ Ready' : 'Mark ready'}
        </button>
      {/if}
      <button type="button" class="compare-toggle" class:on={comparing} disabled={!t?.candidates}
        onclick={() => deck.toggleCompare()} aria-pressed={comparing}
        title={t?.candidates ? "Compare Booth's and rekordbox's grids (⇧G)" : 'No rekordbox grid for this track'}>Compare</button>
      <button class="close" type="button" onclick={() => deck.toggle()} aria-label="Close deck" title="Close deck (D)">⌄</button>
    </header>
    <WaveCanvas mode="scroll" wave={deck.wave} track={t} heightPx={120} spanMs={deck.spanMs} onSeek={seek} />
    <WaveCanvas mode="overview" wave={deck.wave} track={t} heightPx={26} onSeek={seek} />
    {#if comparing}<CompareGrids />{/if}
    <div class="cues">
      <CuePads onMenu={openMenu} />
      <MemoryCues onMenu={openMenu} />
    </div>
    {#if menu}<CueMenu at={menu.at} x={menu.x} y={menu.y} onClose={() => (menu = null)} />{/if}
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
  .cues { display: flex; gap: 12px; align-items: center; min-width: 0; }
  .ready {
    background: transparent;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    height: 18px;
    padding: 0 6px;
    font-size: 11px;
    white-space: nowrap;
  }
  .ready:hover:not(:disabled) { color: var(--text); }
  .ready:disabled { opacity: 0.4; cursor: default; }
  .ready.on { color: var(--ok); border-color: currentColor; }
  .compare-toggle {
    background: transparent;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    height: 18px;
    padding: 0 6px;
    font-size: 11px;
  }
  .compare-toggle:hover:not(:disabled) { color: var(--text); }
  .compare-toggle:disabled { opacity: 0.4; cursor: default; }
  .compare-toggle.on { color: var(--text); border-color: var(--text-muted); background: var(--bg); }
</style>
