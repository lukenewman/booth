<script lang="ts">
  /** The places music can come from, as cards: the opening question's, and smaller ones for adding another. */
  import type { SourceChoice } from '$lib/firstRun';
  import { SOURCE_ICONS } from './sourceIcons';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  let { onPick, connected = [], small = false }: {
    onPick: (kind: SourceChoice) => void;
    /** Already connected, so there's nothing more to press. Never folders: there can be several. */
    connected?: SourceChoice[];
    small?: boolean;
  } = $props();

  const CHOICES: { kind: SourceChoice; title: string; what: string }[] = [
    { kind: 'itunes', title: 'iTunes', what: 'Library and playlists' },
    { kind: 'rekordbox', title: 'rekordbox', what: 'Tracks, cues and playlists' },
    { kind: 'folder', title: 'A folder', what: 'Downloads, USB dumps, a drive' },
    { kind: 'discogs', title: 'Discogs', what: 'Your record collection' },
  ];

  /** iTunes can still be reading, or have failed, behind this screen. */
  function what(kind: SourceChoice, usual: string): string {
    if (connected.includes(kind)) return 'Connected';
    if (kind === 'itunes' && musicLibrary.busy) return 'Reading your library…';
    if (kind === 'itunes' && musicLibrary.phase.kind === 'scoping') return 'Pick its playlists to go on.';
    if (kind === 'itunes' && musicLibrary.phase.kind === 'problem') return 'Couldn’t be read. Open to see why.';
    return usual;
  }
</script>

<div class="choices" class:small>
  {#each CHOICES as c (c.kind)}
    <button class="choice {c.kind}" style:--tone={SOURCE_ICONS[c.kind].tone} disabled={connected.includes(c.kind)} onclick={() => onPick(c.kind)}>
      <span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24">{#each SOURCE_ICONS[c.kind].paths as d (d)}<path {d} />{/each}</svg></span>
      <span class="title">{c.title}{#if connected.includes(c.kind)}<span class="tick" aria-hidden="true">✓</span>{/if}</span>
      <span class="what">{what(c.kind, c.what)}</span>
    </button>
  {/each}
</div>

<style>
  .choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .choice {
    display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
    padding: 20px; text-align: left; font: inherit; color: var(--text); cursor: pointer;
    background: var(--bg-raised); border: 1px solid var(--border); border-radius: 10px;
  }
  .choice:hover:not(:disabled) { background: var(--bg-row-hover); border-color: color-mix(in srgb, var(--tone) 60%, transparent); }
  .choice:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .choice:disabled { cursor: default; opacity: 0.6; }
  .icon {
    width: 36px; height: 36px; margin-bottom: 10px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center;
    color: var(--tone); background: color-mix(in srgb, var(--tone) 14%, transparent);
  }
  svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .title { font-size: 16px; font-weight: 600; }
  .tick { color: var(--tone); margin-left: 5px; }
  .what { color: var(--text-muted); font-size: 13px; line-height: 1.4; }

  .small { gap: 10px; }
  .small .choice { display: grid; grid-template-columns: auto 1fr; column-gap: 10px; row-gap: 0; align-items: center; padding: 10px 12px; }
  .small .icon { width: 28px; height: 28px; margin: 0; grid-row: 1 / 3; }
  .small svg { width: 16px; height: 16px; }
  .small .title { font-size: 13px; }
  .small .what { font-size: 11px; }
</style>
