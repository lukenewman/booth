<script lang="ts">
  /**
   * The track's waveform on a canvas. `overview` stretches the 400-column preview
   * over the whole track (the player bar and the deck's bottom strip); `scroll`
   * draws the 150-a-second detail scrolling under a fixed playhead.
   */
  import { onMount } from 'svelte';
  import { player } from '$lib/stores/player.svelte';
  import { columnHeight, columnWhiteness, type DeckWave } from '$lib/deck/waveform';
  import type { DeckGrid, DeckTrack } from '$lib/deck/types';
  import { beatsIn, columnRange, cuesIn, msToX, needsDecoded, scrollViewport, xToMs, type Viewport } from '$lib/deck/geometry';
  import { envelope } from '$lib/deck/decoded';
  import { Scrubber } from '$lib/deck/scrub';
  import { deck } from '$lib/stores/deck.svelte';

  let {
    mode,
    wave,
    track,
    heightPx,
    spanMs = 8000,
    onSeek,
  }: {
    mode: 'overview' | 'scroll';
    wave: DeckWave | null;
    track: DeckTrack | null;
    heightPx: number;
    spanMs?: number;
    onSeek?: (ms: number) => void;
  } = $props();

  let box: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let dragging = $state(false);
  /** Where a drag would seek to; drawn as the playhead, sought on release (each seek is a new range request). */
  let dragMs = $state<number | null>(null);
  /** Scroll mode: ⌥-drag moves the grid instead of the waveform. */
  let draggingGrid = false;
  /** Scroll mode: the pointer's last x while dragging the grid; where a scrub started. */
  let lastX = 0;
  let scrubFromX = 0;
  let scrubFromMs = 0;
  /** A track playing when a scrub starts pauses for it and plays on from where it's let go. */
  let resumeAfterScrub = false;
  const scrubber = new Scrubber();
  const gridDraggable = $derived(mode === 'scroll' && deck.canEdit && !!track?.grid);

  // Read once from the CSS custom properties in app.css.
  let colours = { blue: '#2f7cf6', white: '#cfe3ff', shade: 'rgba(0,0,0,.45)', beat: 'rgba(255,255,255,.18)', bar: 'rgba(255,80,80,.8)', playhead: '#fff', loop: 'rgba(255,150,30,.28)', booth: 'rgba(70,220,190,.8)', rekordbox: 'rgba(255,210,40,.8)' };
  /** Blue mixed toward white by whiteness 0–7. */
  let columnColours: string[] = [];

  function hex(c: string): [number, number, number] {
    const m = c.trim().match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [47, 124, 246];
  }

  onMount(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    colours = {
      blue: v('--wave-blue', colours.blue),
      white: v('--wave-white', colours.white),
      shade: v('--wave-played-shade', colours.shade),
      beat: v('--wave-beat', colours.beat),
      bar: v('--wave-bar', colours.bar),
      playhead: v('--wave-playhead', colours.playhead),
      loop: v('--wave-loop', colours.loop),
      booth: v('--wave-compare-booth', colours.booth),
      rekordbox: v('--wave-compare-rekordbox', colours.rekordbox),
    };
    const [b, w] = [hex(colours.blue), hex(colours.white)];
    columnColours = Array.from({ length: 8 }, (_, i) => {
      const t = i / 7;
      return `rgb(${b.map((c, k) => Math.round(c + (w[k] - c) * t)).join(',')})`;
    });
    const ro = new ResizeObserver(() => (width = box.clientWidth));
    ro.observe(box);
    width = box.clientWidth;
    // ⌘/ctrl + wheel zooms the scroll view. Added by hand: it must not be passive to stop the page zooming.
    const onWheel = (e: WheelEvent) => {
      if (mode !== 'scroll' || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (e.deltaY < 0) deck.zoomIn();
      else deck.zoomOut();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      canvas.removeEventListener('wheel', onWheel);
    };
  });

  const durationMs = () => track?.durationMs ?? (player.duration ? player.duration * 1000 : 0);

  function cueColour(c: DeckTrack['cues'][number]): string {
    if (c.num < 0) return '#e23c3c';
    return c.rgb ? `rgb(${c.rgb.join(',')})` : '#28e214';
  }

  function drawOverview(ctx: CanvasRenderingContext2D, w: number, h: number) {
    if (!wave) return;
    const cols = wave.preview;
    for (let x = 0; x < w; x++) {
      const b = cols[Math.min(cols.length - 1, Math.floor((x / w) * cols.length))];
      const bh = Math.max(1, (columnHeight(b) / 31) * h);
      ctx.fillStyle = columnColours[columnWhiteness(b)];
      ctx.fillRect(x, (h - bh) / 2, 1, bh);
    }
    const dur = durationMs();
    if (!dur) return;
    const v: Viewport = { startMs: 0, endMs: dur, widthPx: w };
    const px = msToX(v, dragMs ?? player.preciseTime() * 1000);
    ctx.fillStyle = colours.shade;
    ctx.fillRect(0, 0, px, h);
    drawLoops(ctx, v, 0, h);
    for (const c of track?.cues ?? []) {
      const x = msToX(v, c.ms);
      ctx.fillStyle = cueColour(c);
      ctx.beginPath();
      ctx.moveTo(x - 3, 0);
      ctx.lineTo(x + 3, 0);
      ctx.lineTo(x, 5);
      ctx.fill();
    }
    ctx.fillStyle = colours.playhead;
    ctx.fillRect(px - 1, 0, 2, h);
  }

  /** Saved loops as a shaded span from start to end. */
  function drawLoops(ctx: CanvasRenderingContext2D, v: Viewport, top: number, h: number) {
    ctx.fillStyle = colours.loop;
    for (const c of track?.cues ?? []) {
      if (c.end === undefined || c.end < v.startMs || c.ms > v.endMs) continue;
      const x0 = msToX(v, c.ms);
      ctx.fillRect(x0, top, Math.max(2, msToX(v, c.end) - x0), h);
    }
  }

  const CUE_LETTERS = 'ABCDEFGH';
  const PLAYHEAD_FRAC = 0.4;
  const FLAG_H = 14;
  /** Cue flags drawn last frame, for click hit tests. */
  let flags: { x: number; ms: number }[] = [];

  /** Compare mode: the candidates not showing, drawn thin under the main grid. With your edit showing, both. */
  function compareGrids(): DeckGrid[] {
    const c = track?.candidates;
    if (!deck.compare || !c) return [];
    const shown = track?.grid?.source;
    return [c.booth, c.rekordbox].filter((g): g is DeckGrid => !!g && g.source !== shown);
  }

  function drawScroll(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const v = scrollViewport(dragMs ?? player.preciseTime() * 1000, spanMs, w, PLAYHEAD_FRAC);
    const top = FLAG_H;
    const wh = h - top;
    // Past the stored detail (a column wider than a pixel), draw the decoded audio once it's ready.
    const deep = needsDecoded(v);
    if (deep) deck.ensureDecoded();
    if (deep && deck.decoded) {
      const e = envelope(deck.decoded, v.startMs, v.endMs, w);
      const mid = top + wh / 2;
      ctx.fillStyle = colours.blue;
      for (let x = 0; x < w; x++) {
        const y0 = mid - e.max[x] * (wh / 2);
        ctx.fillRect(x, y0, 1, Math.max(1, (e.max[x] - e.min[x]) * (wh / 2)));
      }
    } else if (wave && wave.detail.length) {
      // Each pixel shows the tallest stored column under it, so zooming out never drops a peak.
      const cols = wave.detail;
      for (let x = 0; x < w; x++) {
        const [a, b] = columnRange({ startMs: xToMs(v, x), endMs: xToMs(v, x + 1), widthPx: 1 }, cols.length);
        if (a >= cols.length || b <= 0) continue;
        let best = cols[a];
        for (let i = a + 1; i < b; i++) if (columnHeight(cols[i]) > columnHeight(best)) best = cols[i];
        const bh = (columnHeight(best) / 31) * wh;
        if (bh <= 0) continue;
        ctx.fillStyle = columnColours[columnWhiteness(best)];
        ctx.fillRect(x, top + (wh - bh) / 2, 1, bh);
      }
    }
    for (const g of compareGrids()) {
      ctx.fillStyle = colours[g.source as 'booth' | 'rekordbox'];
      for (const b of beatsIn(g, v.startMs, v.endMs)) {
        const x = Math.round(msToX(v, b.ms));
        ctx.fillRect(x, top, 1, wh);
        // A tick on its bar lines, so a bar 1 that differs shows against the main grid's red bars.
        if (b.bar) ctx.fillRect(x - 2, top, 5, 5);
      }
    }
    if (track?.grid) {
      for (const b of beatsIn(track.grid, v.startMs, v.endMs)) {
        const x = Math.round(msToX(v, b.ms));
        ctx.fillStyle = b.bar ? colours.bar : colours.beat;
        ctx.fillRect(b.bar ? x - 1 : x, top, b.bar ? 2 : 1, wh);
      }
    }
    drawLoops(ctx, v, top, wh);
    if (deep && deck.decodeState === 'loading') {
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = colours.white;
      ctx.fillText('loading detail…', w - 4, top + 2);
    }
    flags = [];
    ctx.font = '600 10px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (const c of cuesIn(track?.cues ?? [], v.startMs, v.endMs)) {
      const x = msToX(v, c.ms);
      const col = cueColour(c);
      ctx.fillStyle = col;
      ctx.fillRect(x, top, 1, wh);
      ctx.fillRect(x, 0, 14, FLAG_H - 2);
      ctx.fillStyle = '#000';
      ctx.fillText(c.num >= 0 ? CUE_LETTERS[c.num] ?? '?' : '▼', x + 7, (FLAG_H - 2) / 2 + 0.5);
      flags.push({ x: x + 7, ms: c.ms });
    }
    ctx.fillStyle = colours.playhead;
    ctx.fillRect(Math.round(w * PLAYHEAD_FRAC) - 1, 0, 2, h);
  }

  function draw() {
    if (!canvas || !width) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(heightPx * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(heightPx * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, heightPx);
    if (mode === 'overview') drawOverview(ctx, width, heightPx);
    else drawScroll(ctx, width, heightPx);
  }

  // Animate only while something moves; otherwise redraw once per change.
  $effect(() => {
    void [wave, track, width, heightPx, spanMs, mode, player.currentTime, dragMs, deck.compare];
    if (!player.isPlaying && !dragging) {
      draw();
      return;
    }
    let id = 0;
    const tick = () => {
      draw();
      id = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(id);
  });

  function msAt(e: PointerEvent): number | null {
    const dur = durationMs();
    if (!dur) return null;
    const x = e.clientX - canvas.getBoundingClientRect().left;
    return Math.max(0, Math.min(dur, xToMs({ startMs: 0, endMs: dur, widthPx: width }, x)));
  }

  function onPointerDown(e: PointerEvent) {
    if (mode === 'scroll') {
      // A cue flag jumps there; ⌥-drag moves the grid; any other drag moves the
      // waveform under the playhead, like a jog wheel, and seeks on release.
      const x = e.clientX - canvas.getBoundingClientRect().left;
      const hit = flags.find((f) => Math.abs(f.x - x) <= 7);
      if (hit) {
        onSeek?.(hit.ms);
        return;
      }
      draggingGrid = e.altKey && gridDraggable;
      if (!draggingGrid && !onSeek) return;
      canvas.setPointerCapture(e.pointerId);
      dragging = true;
      lastX = scrubFromX = x;
      scrubFromMs = player.preciseTime() * 1000;
      if (!draggingGrid) {
        resumeAfterScrub = player.isPlaying;
        if (resumeAfterScrub) player.pause();
        deck.ensureDecoded();
        scrubber.begin(scrubFromMs);
      }
      return;
    }
    if (!onSeek) return;
    canvas.setPointerCapture(e.pointerId);
    dragging = true;
    dragMs = msAt(e);
  }
  function onPointerMove(e: PointerEvent) {
    if (!dragging) return;
    if (mode === 'scroll') {
      const x = e.clientX - canvas.getBoundingClientRect().left;
      if (draggingGrid) {
        if (x !== lastX && width) deck.nudge(((x - lastX) / width) * spanMs, true);
        lastX = x;
      } else if (width && x !== scrubFromX) {
        const dur = durationMs();
        const ms = scrubFromMs - ((x - scrubFromX) / width) * spanMs;
        dragMs = Math.max(0, dur ? Math.min(dur, ms) : ms);
        scrubber.move(dragMs, deck.decoded);
      }
    } else dragMs = msAt(e);
  }
  function endDrag() {
    if (dragging && mode === 'scroll' && !draggingGrid) {
      scrubber.end();
      if (resumeAfterScrub) player.resume();
    }
    resumeAfterScrub = false;
    dragging = false;
    draggingGrid = false;
    dragMs = null;
  }
  function onPointerUp(e: PointerEvent) {
    if (!dragging) return;
    if (mode === 'scroll') {
      if (dragMs !== null) onSeek?.(dragMs);
      endDrag();
      return;
    }
    const ms = msAt(e);
    if (ms !== null) onSeek?.(ms);
    dragging = false;
    dragMs = null;
  }
</script>

<div class="wave" bind:this={box} style:height="{heightPx}px">
  <canvas
    bind:this={canvas}
    style:width="{width}px"
    style:height="{heightPx}px"
    class:seekable={mode === 'overview' && !!onSeek}
    class:scrubbable={mode === 'scroll' && !!onSeek}
    title={mode === 'scroll' ? (gridDraggable ? 'Drag to move through the track · ⌥-drag to move the grid' : 'Drag to move through the track') : undefined}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={endDrag}
    aria-label={mode === 'overview' ? 'Track overview, click to seek' : 'Track waveform'}
  ></canvas>
</div>

<style>
  .wave { width: 100%; position: relative; }
  canvas { display: block; }
  .seekable { cursor: pointer; }
  .scrubbable { cursor: grab; }
  .scrubbable:active { cursor: grabbing; }
</style>
