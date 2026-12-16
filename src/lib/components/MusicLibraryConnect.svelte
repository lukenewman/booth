<script lang="ts">
  /**
   * Connecting the Apple Music library: read it straight from the Music app
   * where this Mac can (BOO-259), else find the export Music shares (or let
   * the person pick one), save it, then run the first import. Used by Your
   * library's iTunes window.
   */
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';

  let {
    onConnected,
  }: {
    /** After the first import finishes, so the caller can reload its lists; `failed` when the import didn't. */
    onConnected?: (r: { failed: boolean }) => void;
  } = $props();

  const phase = $derived(musicLibrary.phase);
  let typing = $state(false);
  let typedPath = $state('');

  // Music rewrites the export within seconds of any library change, so one
  // untouched for weeks usually means sharing was switched off.
  const STALE_DAYS = 14;

  const connect = (path?: string) => musicLibrary.connect(path, onConnected);
  const choose = () => musicLibrary.choose(onConnected);

  function isStale(iso: string): boolean {
    return Date.now() - new Date(iso).getTime() > STALE_DAYS * 86_400_000;
  }

  const busy = $derived(musicLibrary.busy);
  const fmt = new Intl.NumberFormat();
</script>

{#snippet whatComesIn()}<p>Every track in your library comes in. Playlists are extra: you can pick those next.</p>{/snippet}
{#snippet whyMacosAsks()}<p>macOS may ask for access to any folder where your music lives, like Downloads. Booth needs it to play and analyze those files. Allow it.</p>{/snippet}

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
          <p class="note">Booth reads your library straight from the Music app, so tracks you add there show up here on their own.</p>
        {/if}
      {/if}
      {#if !phase.live && isStale(phase.modifiedAt)}
        <p class="note">
          Music last updated this file on {new Date(phase.modifiedAt).toLocaleDateString()}. If you’ve
          changed your library since, check that sharing is still on (Music → Settings → Advanced).
        </p>
      {/if}
    </div>
  {:else if phase.kind === 'importing'}
    <p role="status">Found {fmt.format(phase.trackCount)} tracks. Importing…</p>
  {:else}
    {#if phase.kind === 'problem'}
      <div class="problem" role="alert">
        {#if phase.problem === 'missing'}
          <p>
            Booth couldn’t find the library file. In Music, choose <em>Music → Settings…</em>, open
            <em>Advanced</em>, and turn on <em>Share iTunes Library XML with other applications</em>.
            Music writes the file a few seconds later.
          </p>
        {:else if phase.problem === 'no_permission'}
          <p>
            macOS is keeping Booth out of your Music folder. Open <em>System Settings → Privacy &amp; Security
            → Files and Folders</em>, turn on <em>Music Folder</em> under Booth, then try again.
          </p>
        {:else if phase.problem === 'unreadable'}
          <p>Booth couldn’t read your library from the Music app. {phase.message ?? ''}</p>
          <p>You can choose an exported copy instead: in Music, <em>File → Library → Export Library…</em></p>
        {:else if phase.problem === 'another_library'}
          <p>{phase.message}</p>
        {:else if phase.problem === 'not_a_library'}
          <p>
            {phase.path ?? 'That file'} isn’t an iTunes library export. The one Booth needs is
            <em>Library.xml</em>, in the Music folder inside your Music folder.
          </p>
        {:else}
          <p>Something went wrong talking to Booth. Try again.</p>
        {/if}
      </div>
    {:else if musicLibrary.liveAvailable}
      {@render whatComesIn()}
      <p>
        Booth reads your library straight from the Music app, so new tracks arrive on their own. The
        Music app doesn’t need to be open.
      </p>
      {@render whyMacosAsks()}
    {:else}
      {@render whatComesIn()}
      <p>Booth reads the library file Music shares, so your tracks show up here and play in Booth.</p>
      {@render whyMacosAsks()}
    {/if}

    {#if phase.kind === 'checking' && musicLibrary.liveAvailable}
      <p role="status">Reading your library from the Music app. The first read can take a few minutes.</p>
    {/if}
    <div class="actions">
      <button class="button primary" onclick={() => connect()} disabled={busy}>
        {phase.kind === 'checking' ? 'Looking…' : phase.kind === 'problem' ? 'Try again' : 'Find my iTunes library'}
      </button>
      {#if musicLibrary.canChooseFile}
        <button class="button secondary" onclick={choose} disabled={busy}>Choose file…</button>
      {:else if !typing}
        <button class="button secondary" onclick={() => (typing = true)} disabled={busy}>Enter its location…</button>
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
          disabled={busy}
        />
        <button class="button secondary" type="submit" disabled={!typedPath.trim() || busy}>Use this file</button>
      </form>
    {/if}
  {/if}
</div>

<style>
  .connect p { margin: 0 0 10px; line-height: 1.5; color: var(--text-muted); }
  .connect em { font-style: normal; color: var(--text); }
  .connect .good { color: var(--text); }
  .connect .note { font-size: 12px; color: var(--text-subtle); }
  .problem p { color: var(--text); }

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
