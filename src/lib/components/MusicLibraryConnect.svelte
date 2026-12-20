<script lang="ts">
  /**
   * Connecting the Apple Music library: read it straight from the Music app
   * where this Mac can (BOO-259), else find the export Music shares (or let
   * the person pick one), save it, then run the first import and, while that
   * runs, ask which playlists to bring (BOO-333). Used by the first run and
   * Settings' iTunes window.
   */
  import ChoiceCards from './ChoiceCards.svelte';
  import ConnectPicture from './ConnectPicture.svelte';
  import HeadsUp from './HeadsUp.svelte';
  import ReadProgress from './ReadProgress.svelte';
  import { importSummary } from '$lib/playlistImport';
  import PlaylistImportPanel from './PlaylistImportPanel.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  let {
    onConnected,
  }: {
    /** After the first import finishes, so the caller can reload its lists; `failed` when the import didn't. */
    onConnected?: (r: { failed: boolean }) => void;
  } = $props();

  const phase = $derived(musicLibrary.phase);
  const pick = $derived(musicLibrary.pick);
  let typing = $state(false);
  let typedPath = $state('');
  /** The steps for exporting by hand are open. */
  let manual = $state(false);

  // Music rewrites the export within seconds of any library change, so one
  // untouched for weeks usually means sharing was switched off.
  const STALE_DAYS = 14;

  const connect = (path?: string) => {
    manual = false;
    return musicLibrary.connect(path, onConnected);
  };
  const choose = () => musicLibrary.choose(onConnected);

  function isStale(iso: string): boolean {
    return Date.now() - new Date(iso).getTime() > STALE_DAYS * 86_400_000;
  }

  /** The way on is an exported file, so choosing one is the main button. */
  const needsFile = $derived(phase.kind === 'problem' && (phase.problem === 'missing' || phase.problem === 'not_a_library'));
  /** macOS guards the Music folder with its own switch; an export saved elsewhere falls under Files & Folders. */
  const inMusicFolder = (path?: string) => !path || path.startsWith('~/Music/');
  /** Most likely macOS said no. The way on is its switch; exporting by hand is there for whoever would rather. */
  const keptOut = $derived(phase.kind === 'problem' && (phase.problem === 'unreadable' || (phase.problem === 'no_permission' && inMusicFolder(phase.path))));
  const fmt = new Intl.NumberFormat();
</script>

{#snippet exportSteps()}
  <ol>
    <li>In the Music app, choose <em>File → Library → Export Library…</em></li>
    <li>Save it anywhere, under any name.</li>
    <li>Come back here and choose that file.</li>
  </ol>
  <ConnectPicture of="music-export" />
  <p class="note">An exported copy doesn’t update on its own. To bring in new music later, export again over the same file.</p>
{/snippet}

{#snippet privacySteps()}
  <p>To let Booth in:</p>
  <ol>
    <li>Open <em>System Settings → Privacy &amp; Security → Media &amp; Apple Music</em>.</li>
    <li>Turn on <em>booth</em>. If macOS asks to quit and reopen it, let it.</li>
    <li>Come back here and try again.</li>
  </ol>
  <ConnectPicture of="macos-privacy" />
{/snippet}

{#snippet chooseFile(look: 'primary' | 'secondary')}
  {#if musicLibrary.canChooseFile}
    <button class="button {look}" onclick={choose}>Choose file…</button>
  {:else if !typing}
    <button class="button {look}" onclick={() => (typing = true)}>Enter its location…</button>
  {/if}
{/snippet}

{#snippet chosen()}
  {#if pick.kind === 'choosing'}
    <div class="playlists"><PlaylistImportPanel offer onPick={(ids) => void musicLibrary.pickPlaylists(ids)} /></div>
  {:else if pick.kind === 'waiting'}
    <p class="note">{phase.kind === 'done' && phase.failed ? 'The playlists you picked come over once a sync works. Press Sync now to try again.' : 'The playlists you picked come over once the tracks are in.'}</p>
  {:else if pick.kind === 'importing'}
    <p class="note" role="status">Importing your playlists…</p>
  {:else if pick.kind === 'done'}
    <p class="good" role="status">{importSummary(pick.summary)}</p>
  {:else if pick.kind === 'problem'}
    <p role="alert">Your playlists didn’t come over. {pick.message}</p>
    <div class="actions"><button class="button secondary" onclick={() => void musicLibrary.bringPlaylists({ again: true })}>Try again</button></div>
  {/if}
{/snippet}

<div class="connect">
  {#if phase.kind === 'done'}
    <div role="status">
      {#if phase.failed}
        <p>
          Connected, but the first import hit a problem. Booth tries again on its next sync,
          and the Local source shows what went wrong.
        </p>
      {:else}
        <p class="good">Imported {fmt.format(phase.trackCount)} tracks from iTunes.</p>
        {#if phase.live}
          <p class="note">Booth reads your library straight from the Music app, so {musicLibrary.bringing === 'playlists' ? 'songs you add to those playlists' : 'tracks you add there'} show up here on their own.</p>
        {/if}
      {/if}
      {#if !phase.live && isStale(phase.modifiedAt)}
        <p class="note">
          Music last updated this file on {new Date(phase.modifiedAt).toLocaleDateString()}. If you’ve
          changed your library since, export it again over the same file.
        </p>
      {/if}
    </div>
    {@render chosen()}
  {:else if phase.kind === 'scoping'}
    <p class="good" role="status">{phase.trackCount === null ? 'Booth has read your iTunes library.' : `Found ${fmt.format(phase.trackCount)} tracks in your library.`}</p>
    <div class="playlists"><PlaylistImportPanel offer scope onPick={(ids, folders) => void musicLibrary.pickScope(ids, folders, onConnected)} /></div>
  {:else if phase.kind === 'importing'}
    <p role="status">Found {fmt.format(phase.trackCount)} tracks. Importing…</p>
    {@render chosen()}
  {:else if phase.kind === 'checking'}
    <div class="reading" role="status">
      <span class="spinner" aria-hidden="true"></span>
      <p class="good">Reading your iTunes library…</p>
      <ReadProgress />
      {#if musicLibrary.liveAvailable}<p>The first time can take a few minutes.</p>{/if}
      <HeadsUp>If macOS asks whether Booth can access your music, click “Allow”.</HeadsUp>
    </div>
  {:else}
    {#if phase.kind === 'problem'}
      <div class="problem" role="alert">
        {#if manual}
          <p>Booth can read a copy you export from the Music app instead:</p>
          {@render exportSteps()}
        {:else if keptOut}
          <p class="error-callout">Booth couldn’t read your iTunes library. {phase.message ?? 'macOS is keeping Booth out of it.'}</p>
          {@render privacySteps()}
        {:else if phase.problem === 'missing'}
          <p class="error-callout">Booth couldn’t find your iTunes library. You can export a copy for it instead:</p>
          {@render exportSteps()}
        {:else if phase.problem === 'no_permission'}
          <p class="error-callout">macOS is keeping Booth out of the folder that file is in.</p>
          <p>
            Open <em>System Settings → Privacy &amp; Security → Files &amp; Folders</em>, turn on that folder under
            <em>booth</em>, then choose the file again.
          </p>
        {:else if phase.problem === 'another_library'}
          <p class="error-callout">{phase.message}</p>
        {:else if phase.problem === 'not_a_library'}
          <p class="error-callout">{phase.path ?? 'That file'} isn’t a whole iTunes library. To get one:</p>
          {@render exportSteps()}
        {:else}
          <p class="error-callout">Something went wrong talking to Booth. Try again.</p>
        {/if}
      </div>
    {:else}
      <div class="bringing">
        <ChoiceCards legend="What should come in?" value={musicLibrary.bringing} onChoose={(v) => (musicLibrary.bringing = v)} options={[
          { value: 'library', name: 'Whole library', says: 'Every track comes in. You can pick playlists to bring along.' },
          { value: 'playlists', name: 'Only some playlists', says: 'Just the tracks in playlists you pick, once Booth has read your library.' },
        ]} />
        <p class="note">You can change this later in Settings.</p>
      </div>
      <HeadsUp>macOS may ask for access to any folder where your music lives, like Downloads. Booth needs it to play and analyze those files. Click “Allow” when it asks.</HeadsUp>
    {/if}

    <div class="actions">
      {#if manual}
        {@render chooseFile('primary')}
        <button class="button secondary" onclick={() => (manual = false)}>Back to the permission steps</button>
      {:else if keptOut}
        <button class="button primary" onclick={() => connect()}>Try again</button>
        <button class="button secondary" onclick={() => (manual = true)}>Try manual export</button>
      {:else if needsFile}
        {@render chooseFile('primary')}
        <button class="button secondary" onclick={() => connect()}>Try again</button>
      {:else}
        <button class="button primary" onclick={() => connect()}>{phase.kind === 'problem' ? 'Try again' : 'Find my iTunes library'}</button>
        {@render chooseFile('secondary')}
      {/if}
    </div>

    {#if typing && !musicLibrary.canChooseFile}
      <form onsubmit={(e) => { e.preventDefault(); if (typedPath.trim()) void connect(typedPath.trim()); }}>
        <label class="visually-hidden" for="music-xml-path">Location of the library file</label>
        <input
          id="music-xml-path"
          bind:value={typedPath}
          spellcheck="false"
          autocomplete="off"
          placeholder="~/Music/Music/Library.xml"
        />
        <button class="button secondary" type="submit" disabled={!typedPath.trim()}>Use this file</button>
      </form>
    {/if}
  {/if}
</div>

<style>
  .connect p:not(:global(.heads-up p)) { margin: 0 0 10px; line-height: 1.5; color: var(--text-muted); }
  .connect em { font-style: normal; color: var(--text); }
  .connect .good { color: var(--text); }
  .connect .note { font-size: 12px; color: var(--text-subtle); }
  .problem p:not(.note), .problem li { color: var(--text); }
  .connect .problem p.error-callout:not(.note) { margin: 0 0 14px; color: var(--text); }
  .reading :global(.read) { margin: 6px 0 10px; }
  ol { margin: 0 0 12px; padding-left: 20px; line-height: 1.6; }
  .reading { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 24px 0 14px; }
  .reading > p { margin: 0 0 6px; }
  .reading :global(.heads-up) { margin: 12px 0 0; }
  .spinner { width: 28px; height: 28px; margin-bottom: 14px; border: 3px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 4s; } }

  .bringing { margin: 0 0 14px; }
  .connect .bringing .note:not(:global(.heads-up p)) { margin: 10px 0 0; }
  .playlists { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border); }
  .playlists :global(.import) { margin: 0; padding: 0; border: 0; }
  /* Bringing them is what this step is asking; elsewhere the panel is one thing among several. */
  .playlists :global(.actions button:not(.link)) { height: 32px; padding: 0 14px; font-weight: 500; background: var(--accent); border-color: transparent; color: var(--bg-sunken); }
  .playlists :global(.actions button:not(.link):hover:not(:disabled)) { background: var(--accent-strong); }

  .actions, form { display: flex; gap: 8px; flex-wrap: wrap; }
  form { margin-top: 8px; }

  .button {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 0 14px;
    border-radius: var(--radius);
    font-weight: 500;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.secondary:hover:not(:disabled) { border-color: var(--text-subtle); }
  .button.primary { background: var(--accent); color: var(--bg-sunken); }
  .button.primary:hover:not(:disabled) { background: var(--accent-strong); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    background: var(--bg-input);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    font-family: var(--font-mono);
    font-size: 13px;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
</style>
