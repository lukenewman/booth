<script lang="ts">
  /** The first run's opening question (BOO-251): where the music is, as three cards. */
  import type { SourceChoice } from '$lib/firstRun';

  let { onPick, onRestore }: {
    onPick: (kind: SourceChoice) => void;
    /** Moving to a new Mac; left out, there's no link (a build without Booth Cloud). */
    onRestore?: () => void;
  } = $props();

  const CHOICES: { kind: SourceChoice; title: string; what: string; icon: string[] }[] = [
    { kind: 'itunes', title: 'iTunes', what: 'Library and playlists', icon: ['M9 18V5l12-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
    { kind: 'folder', title: 'A folder', what: 'Downloads, USB dumps, a drive', icon: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z'] },
    { kind: 'discogs', title: 'Discogs', what: 'Your record collection', icon: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
  ];
</script>

<div class="question">
  <h1>Connect your first source</h1>
  <p class="sub">Booth brings your sources together into one library. Pick one to start. You can add more later.</p>
  <div class="choices">
    {#each CHOICES as c (c.kind)}
      <button class="choice {c.kind}" onclick={() => onPick(c.kind)}>
        <span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24">{#each c.icon as d (d)}<path {d} />{/each}</svg></span>
        <span class="title">{c.title}</span>
        <span class="what">{c.what}</span>
      </button>
    {/each}
  </div>
  {#if onRestore}<button class="restore" onclick={onRestore}>Restore from Booth Cloud</button>{/if}
</div>

<style>
  .question { width: 100%; max-width: 780px; text-align: center; }
  h1 { font-size: 26px; font-weight: 600; margin: 0 0 8px; }
  .sub { color: var(--text-muted); margin: 0 0 28px; }
  .choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
  .choice {
    --tone: #6f9fd8;
    display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
    padding: 20px; text-align: left; font: inherit; color: var(--text); cursor: pointer;
    background: var(--bg-raised); border: 1px solid var(--border); border-radius: 10px;
  }
  .choice.folder { --tone: #6fbf73; }
  .choice.discogs { --tone: var(--src-discogs); }
  .choice:hover { background: var(--bg-row-hover); border-color: color-mix(in srgb, var(--tone) 60%, transparent); }
  .choice:focus-visible, .restore:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .icon {
    width: 36px; height: 36px; margin-bottom: 10px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center;
    color: var(--tone); background: color-mix(in srgb, var(--tone) 14%, transparent);
  }
  svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .title { font-size: 16px; font-weight: 600; }
  .what { color: var(--text-muted); font-size: 13px; line-height: 1.4; }
  .restore { margin-top: 24px; background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .restore:hover { color: var(--text); }
</style>
