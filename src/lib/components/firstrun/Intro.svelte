<script lang="ts">
  /**
   * What a source is, before the first run asks for one (BOO-251): three places music lives, drawn
   * flowing into one library, where a record that's in two of them is one entry. Made-up music.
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

  let heading: HTMLElement;
  onMount(() => heading.focus({ preventScroll: true }));
</script>

{#snippet icon(kind: SourceChoice)}
  <svg class="icon" viewBox="0 0 24 24" style:color={SOURCE_ICONS[kind].tone}>{#each SOURCE_ICONS[kind].paths as d (d)}<path {d} />{/each}</svg>
{/snippet}

<div class="intro">
  <h1 bind:this={heading} tabindex="-1">Your music lives in a few places</h1>
  <p class="sub">Booth calls each one a source. Connect them, and everything shows up as one library. Your files stay where they are.</p>

  <div class="picture" role="img" aria-label="iTunes, a folder and Discogs each hold a few records. Lines lead from all three into one Booth library, where a record that is in both iTunes and Discogs is listed once.">
    <div class="sources">
      {#each SOURCES as s (s.kind)}
        <div class="source" style:--tone={SOURCE_ICONS[s.kind].tone}>
          <span class="name">{@render icon(s.kind)}{s.name}</span>
          {#each s.holds as title (title)}<span class="holds">{title}</span>{/each}
        </div>
      {/each}
    </div>
    <svg class="lines" viewBox="0 0 100 300" preserveAspectRatio="none">
      <path d="M0 50 C60 50 40 150 100 150" style:stroke={SOURCE_ICONS.itunes.tone} />
      <path d="M0 150 L100 150" style:stroke={SOURCE_ICONS.folder.tone} />
      <path d="M0 250 C60 250 40 150 100 150" style:stroke={SOURCE_ICONS.discogs.tone} />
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
  </div>

  <p class="aside">A record you have in two places shows up once.</p>
  <button class="next" onclick={onNext}>Get started</button>
</div>

<style>
  .intro { width: 100%; max-width: 780px; text-align: center; }
  h1 { font-size: 26px; font-weight: 600; margin: 0 0 8px; outline: none; }
  .sub { color: var(--text-muted); margin: 0 auto 30px; max-width: 560px; line-height: 1.5; }
  .picture { display: grid; grid-template-columns: minmax(0, 220px) minmax(50px, 120px) minmax(0, 300px); justify-content: center; align-items: center; text-align: left; }
  .sources { display: grid; grid-template-rows: repeat(3, 84px); gap: 12px; }
  .source { display: flex; flex-direction: column; justify-content: center; gap: 2px; padding: 0 14px; background: var(--bg-raised); border: 1px solid var(--border); border-left: 3px solid var(--tone); border-radius: 8px; }
  .name { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13px; margin-bottom: 2px; }
  .holds { color: var(--text-subtle); font-size: 12px; padding-left: 24px; }
  .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .lines { width: 100%; height: 276px; }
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
  /* A narrow window: the sleeves and artists go, so titles keep to a line. */
  @media (max-width: 620px) {
    .picture { grid-template-columns: minmax(0, 1fr) 32px minmax(0, 1.25fr); }
    .source, .library { padding-left: 10px; padding-right: 10px; }
    .holds { padding-left: 0; }
    .art, .artist { display: none; }
    .record { gap: 6px; }
    .from { gap: 3px; }
  }
  .aside { margin: 18px 0 22px; color: var(--text-subtle); font-size: 12px; }
  .next { height: 36px; padding: 0 20px; border: 0; border-radius: var(--radius); background: var(--accent); color: var(--bg-sunken); font: inherit; font-weight: 500; cursor: pointer; }
  .next:hover { background: var(--accent-strong); }
  .next:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
