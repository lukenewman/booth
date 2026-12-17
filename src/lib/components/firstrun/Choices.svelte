<script lang="ts">
  /** The three places music can come from, as cards: the opening question's, and smaller ones for adding another. */
  import type { SourceChoice } from '$lib/firstRun';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  let { onPick, connected = [], small = false }: {
    onPick: (kind: SourceChoice) => void;
    /** Already connected, so there's nothing more to press. Never folders: there can be several. */
    connected?: SourceChoice[];
    small?: boolean;
  } = $props();

  const CHOICES: { kind: SourceChoice; title: string; what: string; icon: string[] }[] = [
    { kind: 'itunes', title: 'iTunes', what: 'Library and playlists', icon: ['M9 18V5l12-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
    { kind: 'folder', title: 'A folder', what: 'Downloads, USB dumps, a drive', icon: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z'] },
    { kind: 'discogs', title: 'Discogs', what: 'Your record collection', icon: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
  ];

  /** iTunes can still be reading, or have failed, behind this screen. */
  function what(kind: SourceChoice, usual: string): string {
    if (connected.includes(kind)) return 'Connected';
    if (kind === 'itunes' && musicLibrary.busy) return 'Reading your library…';
    if (kind === 'itunes' && musicLibrary.phase.kind === 'problem') return 'Couldn’t be read. Open to see why.';
    return usual;
  }
</script>

<div class="choices" class:small>
  {#each CHOICES as c (c.kind)}
    <button class="choice {c.kind}" disabled={connected.includes(c.kind)} onclick={() => onPick(c.kind)}>
      <span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24">{#each c.icon as d (d)}<path {d} />{/each}</svg></span>
      <span class="title">{c.title}{#if connected.includes(c.kind)}<span class="tick" aria-hidden="true">✓</span>{/if}</span>
      <span class="what">{what(c.kind, c.what)}</span>
    </button>
  {/each}
</div>

<style>
  .choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
  .choice {
    --tone: #6f9fd8;
    display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
    padding: 20px; text-align: left; font: inherit; color: var(--text); cursor: pointer;
    background: var(--bg-raised); border: 1px solid var(--border); border-radius: 10px;
  }
  .choice.folder { --tone: #6fbf73; }
  .choice.discogs { --tone: var(--src-discogs); }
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

  .small { grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
  .small .choice { display: grid; grid-template-columns: auto 1fr; column-gap: 10px; row-gap: 0; align-items: center; padding: 10px 12px; }
  .small .icon { width: 28px; height: 28px; margin: 0; grid-row: 1 / 3; }
  .small svg { width: 16px; height: 16px; }
  .small .title { font-size: 13px; }
  .small .what { font-size: 11px; }
</style>
