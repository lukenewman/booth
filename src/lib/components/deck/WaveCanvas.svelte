<script lang="ts">
  /**
   * The track's waveform on a canvas. `overview` stretches the 400-column preview
   * over the whole track (the player bar and the deck's bottom strip); `scroll`
   * draws the 150-a-second detail scrolling under a fixed playhead.
   */
  import { onMount } from 'svelte';
  import { player } from '$lib/stores/player.svelte';
  import { columnHeight, columnWhiteness, type DeckWave } from '$lib/deck/waveform';
  import type { DeckTrack } from '$lib/deck/types';
  import { msToX, xToMs, type Viewport } from '$lib/deck/geometry';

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

  // Read once from the CSS custom properties in app.css.
  let colours = { blue: '#2f7cf6', white: '#cfe3ff', shade: 'rgba(0,0,0,.45)', beat: 'rgba(255,255,255,.18)', bar: 'rgba(255,80,80,.8)', playhead: '#fff' };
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
    };
    const [b, w] = [hex(colours.blue), hex(colours.white)];
    columnColours = Array.from({ length: 8 }, (_, i) => {
      const t = i / 7;
      return `rgb(${b.map((c, k) => Math.round(c + (w[k] - c) * t)).join(',')})`;
    });
    const ro = new ResizeObserver(() => (width = box.clientWidth));
    ro.observe(box);
    width = box.clientWidth;
    return () => ro.disconnect();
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
    const px = msToX(v, player.preciseTime() * 1000);
    ctx.fillStyle = colours.shade;
    ctx.fillRect(0, 0, px, h);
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
  }

  // Animate only while something moves; otherwise redraw once per change.
  $effect(() => {
    void [wave, track, width, heightPx, spanMs, mode, player.currentTime];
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

  function seekAt(e: PointerEvent) {
    const dur = durationMs();
    if (!dur || !onSeek) return;
    const x = e.clientX - canvas.getBoundingClientRect().left;
    onSeek(Math.max(0, Math.min(dur, xToMs({ startMs: 0, endMs: dur, widthPx: width }, x))));
  }

  function onPointerDown(e: PointerEvent) {
    if (mode !== 'overview') return;
    canvas.setPointerCapture(e.pointerId);
    dragging = true;
    seekAt(e);
  }
  function onPointerMove(e: PointerEvent) {
    if (dragging) seekAt(e);
  }
  function onPointerUp(e: PointerEvent) {
    if (!dragging) return;
    seekAt(e);
    dragging = false;
  }
</script>

<div class="wave" bind:this={box} style:height="{heightPx}px">
  <canvas
    bind:this={canvas}
    style:width="{width}px"
    style:height="{heightPx}px"
    class:seekable={mode === 'overview' && !!onSeek}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={() => (dragging = false)}
    aria-label={mode === 'overview' ? 'Track overview, click to seek' : 'Track waveform'}
  ></canvas>
</div>

<style>
  .wave { width: 100%; position: relative; }
  canvas { display: block; }
  .seekable { cursor: pointer; }
</style>
