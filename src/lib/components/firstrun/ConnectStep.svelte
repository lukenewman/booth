<script lang="ts">
  /**
   * One connect step of the first run: the same panel Settings opens, with a way back. It only
   * says when something is connected; FirstRun decides what shows next.
   */
  import { onMount, type Snippet } from 'svelte';
  import type { SourceChoice } from '$lib/firstRun';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';
  import DiscogsConnect from '../DiscogsConnect.svelte';
  import FolderSourcesPanel from '../FolderSourcesPanel.svelte';
  import MusicLibraryConnect from '../MusicLibraryConnect.svelte';
  import RekordboxStep from './RekordboxStep.svelte';

  let { kind, onBack, onConnected, restore }: {
    kind: SourceChoice | 'restore';
    onBack: () => void;
    onConnected: (kind: SourceChoice) => void;
    /** Restoring from Booth Cloud, in builds that have it. */
    restore?: Snippet;
  } = $props();

  // DiscogsConnect carries its own heading.
  const TITLES: Partial<Record<SourceChoice | 'restore', string>> = { itunes: 'Connect iTunes', rekordbox: 'Connect rekordbox', folder: 'Add a folder', restore: 'Restore from Booth Cloud' };

  // Reading the library takes the whole step: no Back, which would look like it stops the read. The
  // read can last minutes, so there's still a way to do something else; it carries on behind that.
  const reading = $derived(kind === 'itunes' && musicLibrary.phase.kind === 'checking');

  let step: HTMLElement;
  onMount(() => {
    // Says whether Booth can read the Music app itself and show a file picker; it reads no library.
    if (kind === 'itunes') void musicLibrary.load();
    step.focus({ preventScroll: true }); // the card that was pressed is gone, and focus with it
  });
</script>

<section class="step {kind}" bind:this={step} tabindex="-1" aria-label={TITLES[kind] ?? 'Connect Discogs'}>
  {#if !reading}<button class="back" onclick={onBack}><span aria-hidden="true">‹</span> Back</button>{/if}
  <div class="panel">
    {#if TITLES[kind] && !reading}<h2>{TITLES[kind]}</h2>{/if}
    {#if kind === 'itunes'}
      <MusicLibraryConnect />
    {:else if kind === 'rekordbox'}
      <RekordboxStep onStarted={() => onConnected('rekordbox')} />
    {:else if kind === 'folder'}
      <FolderSourcesPanel onAdded={() => onConnected('folder')} />
    {:else if kind === 'discogs'}
      <DiscogsConnect onConnected={() => onConnected('discogs')} />
    {:else}
      {@render restore?.()}
    {/if}
  </div>
  {#if reading}<button class="meanwhile" onclick={onBack}>Connect something else while this runs</button>{/if}
</section>

<style>
  .step { width: 100%; max-width: 560px; outline: none; }
  .back { background: none; border: 0; padding: 4px 0; margin-bottom: 10px; color: var(--text-muted); cursor: pointer; font: inherit; font-size: 13px; }
  .meanwhile { display: block; margin: 16px auto 0; background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .meanwhile:hover { color: var(--text); }
  .back:hover { color: var(--text); }
  .back:focus-visible, .meanwhile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .panel { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 10px; padding: 22px 24px; }
  h2 { font-size: 16px; font-weight: 600; margin: 0 0 10px; }
  /* The panel's own small label and rule belong to a page with more under it. */
  .folder .panel :global(.folders) { margin: 0; padding: 0; border: 0; }
  .folder .panel :global(.folders .line) { display: none; }
  /* Choosing a folder is this step's one action; in Settings it's one of several. */
  .folder .panel :global(.row .button.secondary) { height: 32px; padding: 0 14px; background: var(--accent); border-color: transparent; color: var(--bg-sunken); }
  .folder .panel :global(.row .button.secondary:hover:not(:disabled)) { background: var(--accent-strong); }
  /* RestoreFlow takes its controls' look from the page around it. */
  .restore .panel :global(form) { display: flex; gap: 8px; flex-wrap: wrap; }
  .restore .panel :global(p) { margin: 0; line-height: 1.5; color: var(--text-muted); }
  .restore .panel :global(input:not([type='radio'])) {
    flex: 1; min-width: 180px; height: 32px; padding: 0 10px;
    background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: var(--radius); font-size: 13px;
  }
  .restore .panel :global(.button) {
    height: 32px; padding: 0 14px; border-radius: var(--radius); font-weight: 500; white-space: nowrap; cursor: pointer;
    background: var(--bg-input); border: 1px solid var(--border-strong); color: var(--text);
  }
  .restore .panel :global(.button:disabled) { opacity: .5; cursor: default; }
  .restore .panel :global(.link) { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .restore .panel :global(.muted) { color: var(--text-subtle); font-size: 12px; }
  .restore .panel :global(.problem) { color: var(--danger); }
  .restore .panel :global(.warn) { color: var(--warn); }
  .restore .panel :global(.visually-hidden) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
