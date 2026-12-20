<script lang="ts">
  /**
   * The first run's second screen (BOO-251): what each source is doing, what's
   * happening to the iTunes playlists they picked, and Continue, which opens as soon as anything is in or any source has finished.
   */
  import { onMount, untrack } from 'svelte';
  import type { ArrivingSource, FirstRunView, SourceChoice } from '$lib/firstRun';
  import { firstRun } from '$lib/stores/firstRun.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';
  import { importProgress, importResult, importRunning } from '$lib/rekordboxImport';
  import { rekordboxImport } from '$lib/stores/rekordboxImport.svelte';
  import { importSummary } from '$lib/playlistImport';
  import { usage } from '$lib/stores/usage.svelte';
  import UsageQuestion from '../usage/UsageQuestion.svelte';
  import Choices from './Choices.svelte';
  import HeadsUp from '../HeadsUp.svelte';
  import ReadProgress from '../ReadProgress.svelte';

  let { view }: { view: FirstRunView } = $props();

  const fmt = new Intl.NumberFormat();
  const count = (n: number, one: string) => `${fmt.format(n)} ${one}${n === 1 ? '' : 's'}`;
  const UNIT: Record<SourceChoice, string> = { itunes: 'track', rekordbox: 'track', folder: 'file', discogs: 'release' };
  const phase = $derived(musicLibrary.phase);

  // Still looking for the library, or couldn't read it: the server has nothing to list for it yet.
  const unlisted = $derived(!view.sources.some((s) => s.kind === 'itunes') && (phase.kind === 'checking' || phase.kind === 'problem'));
  // Trying rekordbox again can wait a while for a sync to finish: say it's on its way at once.
  const sources = $derived(view.sources.map((s): ArrivingSource => (s.kind === 'rekordbox' && rekordboxImport.starting ? { ...s, state: 'working', problem: null } : s)));
  // rekordbox can be imported again while nothing came of it: a drive to plug in, another export.
  const connected = $derived(sources.filter((s) => s.kind !== 'folder' && !(s.kind === 'rekordbox' && (s.state === 'empty' || s.state === 'failed'))).map((s) => s.kind));

  // What the import itself says, beyond its count: the step it's on, files it couldn't find, playlists.
  const rb = $derived(rekordboxImport.state);
  const rbMore = $derived(rb.phase === 'done' ? importResult(rb).slice(1) : []);
  onMount(() => { if (view.sources.some((s) => s.kind === 'rekordbox')) void rekordboxImport.load(); });

  function says(s: ArrivingSource): string {
    if (s.kind === 'rekordbox') {
      if (s.state === 'working') return importRunning(rb) ? importProgress(rb) : 'Importing from rekordbox…';
      if (s.state === 'failed') return s.problem ?? 'The import didn’t finish.';
      if (s.state === 'empty') return 'No tracks came in.';
    }
    if (s.kind === 'itunes' && phase.kind === 'scoping') return 'Read. Waiting for you to pick which playlists come in.';
    switch (s.state) {
      case 'working':
        if (s.kind === 'itunes') return phase.kind === 'importing' ? `Found ${count(phase.trackCount, 'track')}. Importing…` : 'Reading your iTunes library… This can take a few minutes.';
        // They share one sync, so neither is done before the other.
        if (s.kind === 'folder' && sources.some((o) => o.kind === 'itunes' && o.state === 'working')) return 'Comes in together with iTunes, so it can take a few minutes.';
        return s.kind === 'folder' ? 'Reading the files in this folder…' : 'Reading your Discogs collection…';
      case 'done': return `${count(s.items, UNIT[s.kind])} in`;
      case 'empty': return 'Nothing in here yet. You can add another source below.';
      case 'offline': return 'This drive isn’t connected. Booth reads it once it’s plugged in.';
      case 'failed': return `Booth couldn’t finish reading ${s.name}.`;
    }
  }

  const pick = $derived(musicLibrary.pick);
  /** What became of the playlists picked while connecting iTunes. */
  function playlistsSay(failed: boolean): string | null {
    switch (pick.kind) {
      case 'waiting': return failed
        ? `${count(pick.ids.length, 'playlist')} picked. ${pick.ids.length === 1 ? 'It comes' : 'They come'} over once iTunes has been read.`
        : `${count(pick.ids.length, 'playlist')} picked. ${pick.ids.length === 1 ? 'It comes' : 'They come'} over once the tracks are in.`;
      case 'importing': return `Importing ${count(pick.ids.length, 'playlist')}…`;
      case 'done': return importSummary(pick.summary);
      case 'problem': return `Your playlists didn’t come over. ${pick.message}`;
      default: return null;
    }
  }

  $effect(() => {
    if (firstRun.arriving) return untrack(() => firstRun.follow());
  });

  let finishing = $state(false);
  let stuck = $state(false);
  async function finish() {
    finishing = true;
    stuck = !(await firstRun.finish());
    finishing = false;
  }

  const title = $derived(firstRun.arriving ? 'Your music is importing' : view.tracks || view.releases ? 'Your music is in' : 'Nothing imported yet');

  let heading: HTMLElement;
  // After a restart, finds out whether iTunes still waits for its playlists to be picked (BOO-324).
  onMount(() => { if (phase.kind === 'idle' && view.sources.some((s) => s.kind === 'itunes')) void musicLibrary.load(); });
  onMount(() => heading.focus({ preventScroll: true })); // the step that was open is gone, and focus with it
</script>

<div class="coming-in">
  <h1 bind:this={heading} tabindex="-1">{title}</h1>
  <p class="totals"><strong>{fmt.format(view.tracks)}</strong> {view.tracks === 1 ? 'track' : 'tracks'} <span class="dot" aria-hidden="true">·</span> <strong>{fmt.format(view.releases)}</strong> {view.releases === 1 ? 'release' : 'releases'}</p>

  <ul class="sources" aria-live="polite">
    {#each sources as s (s.id)}
      <li class={s.state}>
        <span class="mark" aria-hidden="true">{s.state === 'done' ? '✓' : s.state === 'failed' ? '!' : s.state === 'working' ? '' : '–'}</span>
        <div class="about">
          <span class="name">{s.name}</span>
          <span class="says">{says(s)}</span>
          {#if s.kind === 'rekordbox' && s.state !== 'working'}{#each rbMore as line (line)}<span class="says">{line}</span>{/each}{/if}
          {#if s.problem && s.kind !== 'rekordbox'}<span class="why">{s.problem}</span>{/if}
          {#if s.kind === 'itunes' && playlistsSay(s.state === 'failed')}<span class="says">{playlistsSay(s.state === 'failed')}</span>{/if}
        </div>
        {#if s.state === 'failed'}<button class="button secondary" onclick={() => void firstRun.retry(s.kind)}>Try again</button>
        {:else if s.kind === 'itunes' && pick.kind === 'choosing'}<button class="button secondary" onclick={() => (firstRun.screen = 'itunes')}>Choose playlists</button>
        {:else if s.kind === 'itunes' && pick.kind === 'problem'}<button class="button secondary" onclick={() => void musicLibrary.bringPlaylists({ again: true })}>Try again</button>{/if}
      </li>
    {/each}
    {#if unlisted}
      <li class={phase.kind === 'problem' ? 'failed' : 'working'}>
        <span class="mark" aria-hidden="true">{phase.kind === 'problem' ? '!' : ''}</span>
        <div class="about">
          <span class="name">iTunes</span>
          <span class="says">{phase.kind === 'problem' ? 'Booth couldn’t read your iTunes library.' : 'Reading your iTunes library…'}</span>
          {#if phase.kind === 'checking'}<ReadProgress />{/if}
        </div>
        {#if phase.kind === 'problem'}<button class="button secondary" onclick={() => (firstRun.screen = 'itunes')}>See why</button>{/if}
      </li>
    {/if}
  </ul>
  {#if unlisted && phase.kind === 'checking'}<div class="asks"><HeadsUp>If macOS asks whether Booth can access your music, click “Allow”.</HeadsUp></div>{/if}

  <h2>Add another source</h2>
  <Choices small {connected} onPick={(kind) => (firstRun.screen = kind)} />

  {#if view.askUsage || usage.answered}<UsageQuestion place="first-run" />{/if}

  <div class="go">
    <span class="hint" role="status">
      {#if stuck}Booth didn’t answer. Try again.
      {:else if !view.canContinue}You can continue as soon as something is in.
      {:else if firstRun.arriving}Importing will continue in the background.{/if}
    </span>
    <button class="button primary" disabled={!view.canContinue || finishing} onclick={finish}>Continue</button>
  </div>
</div>

<style>
  .coming-in { width: 100%; max-width: 640px; }
  h1 { font-size: 26px; font-weight: 600; margin: 0 0 8px; text-align: center; outline: none; }
  h2 { font-size: 13px; font-weight: 600; margin: 26px 0 10px; }
  .totals { margin: 0 0 22px; text-align: center; color: var(--text-muted); font-variant-numeric: tabular-nums; }
  .totals strong { color: var(--text); font-weight: 600; }
  .dot { margin: 0 4px; }
  .sources { list-style: none; margin: 0; padding: 0; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 10px; }
  .sources:empty { display: none; }
  .asks { margin-top: 12px; }
  li { display: flex; align-items: center; gap: 12px; padding: 12px 16px; }
  li + li { border-top: 1px solid var(--border); }
  .mark { flex: none; width: 18px; height: 18px; line-height: 18px; text-align: center; font-weight: 600; color: var(--text-subtle); }
  .done .mark { color: var(--accent-strong); }
  .failed .mark { color: var(--danger); }
  .working .mark { box-sizing: border-box; border: 2px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .working .mark { animation-duration: 4s; } }
  .about { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .says { color: var(--text-muted); font-size: 13px; line-height: 1.4; }
  .why { color: var(--text-subtle); font-size: 11px; line-height: 1.4; overflow-wrap: anywhere; }
  /* Stays in reach under a long list of folders. */
  .go { position: sticky; bottom: 0; display: flex; align-items: center; justify-content: flex-end; gap: 14px; margin-top: 20px; padding: 14px 0; background: var(--bg); border-top: 1px solid var(--border); }
  .hint { color: var(--text-subtle); font-size: 12px; }
  .button { flex: none; height: 32px; padding: 0 14px; border-radius: var(--radius); border: 1px solid transparent; font: inherit; font-weight: 500; cursor: pointer; }
  .button.secondary { height: 28px; background: var(--bg-input); border-color: var(--border-strong); color: var(--text); font-size: 12px; }
  .button.primary { background: var(--accent); color: var(--bg-sunken); }
  .button.primary:hover:not(:disabled) { background: var(--accent-strong); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
