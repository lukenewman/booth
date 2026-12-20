<script lang="ts">
  /**
   * What a source is, before the first run asks for one (BOO-251): three places music lives, drawn
   * flowing into one library, with notes in the margins pointing at what to see. Made-up music.
   */
  import { onMount } from 'svelte';
  import type { SourceChoice } from '$lib/firstRun';
  import { SOURCE_ICONS } from './sourceIcons';

  let { onNext }: { onNext: () => void } = $props();

  const SOURCES: { kind: SourceChoice; name: string; holds: string[] }[] = [
    { kind: 'itunes', name: 'iTunes', holds: ['Slow Tide', 'Back Room EP'] },
    { kind: 'folder', name: 'A folder', holds: ['Static Rooms'] },
    { kind: 'discogs', name: 'Discogs', holds: ['Slow Tide', 'Paper Lanterns'] },
  ];
  const LIBRARY: { title: string; artist: string; art: string; from: SourceChoice[] }[] = [
    { title: 'Slow Tide', artist: 'Harbor Lights', art: '#4a6a8a', from: ['itunes', 'discogs'] },
    { title: 'Back Room EP', artist: 'Moodswing Collective', art: '#8a5a6a', from: ['itunes'] },
    { title: 'Static Rooms', artist: 'Dept. of Noise', art: '#5a7a5e', from: ['folder'] },
    { title: 'Paper Lanterns', artist: 'Night Bus Trio', art: '#94784a', from: ['discogs'] },
  ];

  /** From the notes to the three cards, the library and Slow Tide. */
  const ARROWS = [
    'M46 86 C52 58 84 42 124 42',
    'M100 137 L124 137',
    'M46 190 C52 216 84 234 124 234',
    'M615 334 C609 320 609 308 614 294',
    'M824 156 C824 126 800 110 766 110',
  ];

  let heading: HTMLElement;
  onMount(() => heading.focus({ preventScroll: true }));
</script>

{#snippet icon(kind: SourceChoice)}
  <svg class="icon" viewBox="0 0 24 24" style:color={SOURCE_ICONS[kind].tone}>{#each SOURCE_ICONS[kind].paths as d (d)}<path {d} />{/each}</svg>
{/snippet}

<div class="intro">
  <h1 bind:this={heading} tabindex="-1">Your music lives in a few places</h1>

  <div class="picture" role="img" aria-label="iTunes, a folder, Discogs and more each hold some of your music. Booth calls each one a source. Everything shows up as one library in Booth, where a record you have in two places shows up once.">
    <p class="note each"><span class="n">1</span>Booth calls each one a source</p>
    <p class="note all"><span class="n">2</span>Everything shows up as one library in Booth</p>
    <div class="sources">
      {#each SOURCES as s (s.kind)}
        <div class="source" style:--tone={SOURCE_ICONS[s.kind].tone}>
          <span class="name">{@render icon(s.kind)}{s.name}</span>
          {#each s.holds as title (title)}<span class="holds">{title}</span>{/each}
        </div>
      {/each}
      <div class="more">and more…</div>
    </div>
    <svg class="lines" viewBox="0 0 100 328" preserveAspectRatio="none">
      <path d="M0 42 C60 42 40 164 100 164" style:stroke={SOURCE_ICONS.itunes.tone} />
      <path d="M0 138 C50 138 50 164 100 164" style:stroke={SOURCE_ICONS.folder.tone} />
      <path d="M0 234 C60 234 40 164 100 164" style:stroke={SOURCE_ICONS.discogs.tone} />
      <path d="M0 308 C60 308 40 164 100 164" style:stroke="var(--text-subtle)" />
    </svg>
    <div class="library">
      <span class="label">Your library in Booth</span>
      {#each LIBRARY as r (r.title)}
        <div class="record">
          <span class="art" style:background={r.art}></span>
          <span class="what"><span class="title">{r.title}</span><span class="artist">{r.artist}</span></span>
          <span class="from">{#each r.from as kind (kind)}{@render icon(kind)}{/each}</span>
        </div>
      {/each}
    </div>
    <p class="note twice"><span class="n">3</span>A record you have in two places shows up once</p>
    <!-- Drawn over the picture at its full width, where everything has a fixed place. -->
    <svg class="arrows" viewBox="0 0 900 388">
      <defs><marker id="intro-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M2 1 L8 5 L2 9" /></marker></defs>
      {#each ARROWS as d (d)}<path {d} marker-end="url(#intro-arrow)" />{/each}
    </svg>
  </div>

  <button class="next" onclick={onNext}>Get started</button>
</div>

<style>
  .intro { width: 100%; max-width: 900px; text-align: center; }
  h1 { font-size: 26px; font-weight: 600; margin: 0 0 24px; outline: none; }
  .picture { position: relative; display: grid; grid-template-columns: 130px 220px 120px 290px 140px; grid-template-rows: 328px 60px; align-items: center; text-align: left; margin-bottom: 30px; }
  .note { margin: 0; color: var(--accent-strong); font-size: 14px; line-height: 1.35; text-wrap: balance; }
  /* Numbered, so they're read in this order and not from the top of the picture. */
  .n { display: block; width: 20px; height: 20px; margin-bottom: 5px; border: 1.5px solid currentColor; border-radius: 50%; font-size: 12px; font-weight: 600; line-height: 17px; text-align: center; }
  .all .n { display: inline-block; margin: 0 8px 0 0; }
  .each { grid-area: 1 / 1; width: 96px; padding-bottom: 52px; }
  .all { grid-area: 2 / 3 / 3 / 6; align-self: center; margin: 14px 20px 0 0; text-align: center; }
  .twice { grid-area: 1 / 5; width: 112px; margin-left: 24px; padding-top: 60px; }
  .sources { grid-area: 1 / 2; }
  .lines { grid-area: 1 / 3; }
  .library { grid-area: 1 / 4; }
  .arrows { position: absolute; inset: 0; width: 900px; height: 388px; pointer-events: none; fill: none; stroke: var(--accent-strong); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .sources { display: grid; grid-template-rows: repeat(3, 84px) 40px; gap: 12px; }
  .more { display: flex; align-items: center; justify-content: center; border: 1px dashed var(--border); border-radius: 8px; color: var(--text-subtle); font-size: 12px; }
  .source { display: flex; flex-direction: column; justify-content: center; gap: 2px; padding: 0 14px; background: var(--bg-raised); border: 1px solid var(--border); border-left: 3px solid var(--tone); border-radius: 8px; }
  .name { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13px; margin-bottom: 2px; }
  .holds { color: var(--text-subtle); font-size: 12px; padding-left: 24px; }
  .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .lines { width: 100%; height: 328px; }
  .lines path { fill: none; stroke-width: 2; stroke-dasharray: 5 6; vector-effect: non-scaling-stroke; opacity: 0.75; animation: flow 1.2s linear infinite; }
  @keyframes flow { to { stroke-dashoffset: -11; } }
  @media (prefers-reduced-motion: reduce) { .lines path { animation: none; } }
  .library { padding: 14px 16px 8px; background: var(--bg-raised); border: 1px solid var(--accent-border); border-radius: 10px; }
  .label { display: block; margin-bottom: 8px; font-size: 13px; font-weight: 600; color: var(--accent-strong); }
  .record { display: flex; align-items: center; gap: 10px; padding: 7px 0; }
  .record + .record { border-top: 1px solid var(--border); }
  .art { flex: none; width: 32px; height: 32px; border-radius: 4px; }
  .what { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .title { font-size: 13px; }
  .artist { color: var(--text-subtle); font-size: 11px; }
  .from { display: flex; gap: 6px; }
  /* No room for margins: the notes go above and below the picture, without arrows. */
  @media (max-width: 947px) {
    .picture { grid-template-columns: minmax(0, 220px) minmax(50px, 120px) minmax(0, 300px); grid-template-rows: auto; justify-content: center; row-gap: 14px; }
    .note { width: auto; margin: 0; padding: 0; text-align: center; }
    .n { display: inline-block; margin: 0 8px 0 0; }
    .each { grid-area: 1 / 1 / 2 / 4; }
    .sources { grid-area: 2 / 1; }
    .lines { grid-area: 2 / 2; }
    .library { grid-area: 2 / 3; }
    .all { grid-area: 3 / 1 / 4 / 4; }
    .twice { grid-area: 4 / 1 / 5 / 4; margin-top: -8px; }
    .arrows { display: none; }
  }
  /* A narrow window: the sleeves and artists go, so titles keep to a line. */
  @media (max-width: 620px) {
    .picture { grid-template-columns: minmax(0, 1fr) 32px minmax(0, 1.25fr); }
    .source, .library { padding-left: 10px; padding-right: 10px; }
    .holds { padding-left: 0; }
    .art, .artist { display: none; }
    .record { gap: 6px; }
    .from { gap: 3px; }
  }
  .next { height: 36px; padding: 0 20px; border: 0; border-radius: var(--radius); background: var(--accent); color: var(--bg-sunken); font: inherit; font-weight: 500; cursor: pointer; }
  .next:hover { background: var(--accent-strong); }
  .next:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
