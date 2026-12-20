<script lang="ts">
  /**
   * Importing from rekordbox (BOO-146, BOO-341): what comes in, the cue and grid
   * choices, then the playlists, then the steps of the import itself. Everything
   * is asked before it starts, so a long one never waits for an answer, and
   * nothing is imported until then. In a dialog, or `inline` in the first run.
   */
  import { onMount, tick } from 'svelte';
  import { importFailed, importProblem, importProgress, importResult, trackLines, type Bring, type PickedPlaylist, type TracksPreview } from '$lib/rekordboxImport';
  import { rekordboxImport } from '$lib/stores/rekordboxImport.svelte';
  import Modal from './Modal.svelte';
  import PlaylistImportPanel from './PlaylistImportPanel.svelte';

  interface Offer {
    matched: number;
    cueSets: { added: number; changed: number; keptMine: number; removedIfOff: number };
    grids: { disagree: number; compared: number };
    choices: { grids: boolean; cues: boolean; cuesGrid: boolean };
    bring: Bring;
  }

  let { onClose, onStarted, inline = false, firstRun = false }: {
    onClose?: () => void;
    /** The import is under way. */
    onStarted?: () => void;
    /** No dialog around it. */
    inline?: boolean;
    /** Leaves out "No new tracks", and starts on the whole collection. */
    firstRun?: boolean;
  } = $props();

  let view = $state<'choices' | 'playlists' | 'import'>('choices');
  let offer = $state<Offer | null>(null);
  let loadProblem = $state<string | null>(null);
  let problem = $state<string | null>(null);

  let kind = $state<Bring['kind']>('library');
  let picked = $state<PickedPlaylist[]>([]);
  let grids = $state(false);
  let cues = $state(true);
  let cuesGrid = $state(true);
  let rightLibrary = $state(false);

  /** What the choice would do; null while it's being worked out. */
  let preview = $state<TracksPreview | null>(null);
  const bring = $derived<Bring>(kind === 'playlists' ? { kind, picked } : { kind });

  onMount(async () => {
    const refused = rekordboxImport.problem;
    await rekordboxImport.load();
    if (rekordboxImport.busy) { view = 'import'; return; }
    // Opened because trying again was refused: say why.
    if (refused) problem = importProblem(refused);
    rekordboxImport.problem = null;
    await load(true);
  });

  async function load(first = false) {
    const res = await fetch('/api/rekordbox/import').catch(() => null);
    const body = await res?.json().catch(() => null);
    if (!res?.ok) { loadProblem = importProblem(res ? body?.problem : 'unreachable'); return; }
    offer = body as Offer;
    if (first) {
      ({ grids, cues, cuesGrid } = offer.choices);
      kind = firstRun && offer.bring.kind === 'none' ? 'library' : offer.bring.kind;
      if (offer.bring.kind === 'playlists') picked = offer.bring.picked;
    }
    await count();
  }

  let asked = 0;
  async function count() {
    const mine = ++asked;
    preview = null;
    const res = await fetch('/api/rekordbox/import/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bring }) }).catch(() => null);
    const body = await res?.json().catch(() => null);
    if (mine !== asked) return; // another choice since
    if (!res?.ok) { loadProblem = importProblem(res ? body?.problem : 'unreachable'); return; }
    preview = body as TracksPreview;
  }

  function choose(next: Bring['kind']) {
    kind = next;
    problem = null;
    void count();
  }

  // While grids is on, rekordbox's grid is on every track it analysed, so the sub-option holds anyway.
  const subChecked = $derived(grids ? true : cues ? cuesGrid : false);
  const subDisabled = $derived(grids || !cues);
  const ready = $derived(!!preview && (!preview.leaving.anotherLibrary || rightLibrary));

  // Each step takes the focus as it appears, so a keyboard or screen reader follows along.
  let stepEl = $state<HTMLElement>();
  async function show(next: typeof view) {
    view = next;
    await tick();
    stepEl?.focus();
  }

  function next() {
    problem = null;
    if (kind === 'none') void start({ kind: 'none' }, []);
    else void show('playlists');
  }

  async function start(what: Bring, playlists: string[]) {
    if (!preview) return;
    const previewed = { modifiedAt: preview.modifiedAt, leaving: preview.leaving.tracks };
    const going = rekordboxImport.start({ bring: what, playlists, choices: { grids, cues, cuesGrid }, previewed, rightLibrary });
    await show('import');
    await settle(await going);
  }

  async function again() {
    await settle(await rekordboxImport.retry());
  }

  /** Refused: back to the choices, with fresh numbers. */
  async function settle(started: boolean) {
    if (started) { onStarted?.(); return; }
    problem = importProblem(rekordboxImport.problem);
    rekordboxImport.problem = null;
    rightLibrary = false;
    const first = !offer;
    preview = null;
    await show('choices');
    await load(first);
  }

  const n = (x: number) => x.toLocaleString();
  const s = (x: number) => (x === 1 ? '' : 's');
</script>

{#snippet bringing(value: Bring['kind'], name: string, rest: string)}
  <label class="option"><input type="radio" name="rekordbox-bring" {value} checked={kind === value} onchange={() => choose(value)} /> <span><em>{name}</em> {rest}</span></label>
{/snippet}

{#snippet body()}
  <div class="step" tabindex="-1" bind:this={stepEl}>
    {#if view === 'import'}
      {@const now = rekordboxImport.state}
      {#if rekordboxImport.busy}
        <div class="working" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>{rekordboxImport.starting ? 'Reading the export…' : importProgress(now)}</p>
          {#if !inline}<p class="muted">You can close this. The import carries on.</p>{/if}
        </div>
      {:else if now.phase === 'done'}
        <div role="status">{#each importResult(now) as line (line)}<p>{line}</p>{/each}</div>
      {:else if now.phase === 'failed'}
        <p class="problem" role="alert">{importFailed(now)}</p>
      {/if}
      {#if !rekordboxImport.busy}
        <div class="actions">
          {#if now.phase === 'failed'}<button class="button primary" onclick={again}>Try again</button>{/if}
          {#if onClose}<button class="button secondary" onclick={onClose}>{now.phase === 'failed' ? 'Close' : 'Done'}</button>{/if}
        </div>
      {/if}
    {:else if view === 'playlists'}
      <!-- What's ticked decides the tracks with "some playlists"; with the whole collection, only which playlists are copied. -->
      {#if kind === 'playlists'}
        <PlaylistImportPanel source="rekordbox" app="rekordbox" offer scope fromExport initial={picked.map((p) => p.id)} cancelLabel="Back" onCancel={() => void show('choices')}
          onPick={(_ids, _folders, chosen) => { picked = chosen; void start({ kind: 'playlists', picked: chosen }, []); }} />
      {:else}
        <PlaylistImportPanel source="rekordbox" app="rekordbox" offer fromExport onPick={(ids) => void start({ kind: 'library' }, ids)} />
        <button class="back" onclick={() => void show('choices')}>Back</button>
      {/if}
    {:else if loadProblem}
      <p class="problem" role="alert">{loadProblem}</p>
      {#if onClose}<div class="actions"><button class="button secondary" onclick={onClose}>Close</button></div>{/if}
    {:else if !offer}
      <p class="muted" role="status">Reading the export…</p>
    {:else}
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
      <fieldset class="bring">
        <legend>What comes in</legend>
        {@render bringing('library', 'Your whole collection.', 'Every track comes in, and you can pick playlists to bring along.')}
        {@render bringing('playlists', 'Only the tracks in some playlists.', 'You pick them next.')}
        {#if !firstRun}{@render bringing('none', 'No new tracks.', 'Only update the tracks already in Booth.')}{/if}
      </fieldset>
      <div class="counts" aria-live="polite">
        {#if preview}
          {#each trackLines(bring, preview) as line (line)}<p>{line}</p>{/each}
          {#if preview.leaving.anotherLibrary}
            <p>This looks like a different rekordbox library.</p>
            <label class="choice"><input type="checkbox" bind:checked={rightLibrary} /> This is the right library</label>
          {/if}
        {:else}
          <p class="muted">Counting…</p>
        {/if}
      </div>

      <fieldset>
        <legend>Cues and grids</legend>
        {#if offer.matched}
          {@const changedSets = offer.cueSets.added + offer.cueSets.changed}
          <p class="muted">{n(offer.matched)} of its tracks {offer.matched === 1 ? 'is' : 'are'} in Booth, with {n(changedSets)} cue set{s(changedSets)} new or changed.{#if offer.grids.compared}{' '}Booth and rekordbox disagree on {n(offer.grids.disagree)} of {n(offer.grids.compared)} grid{s(offer.grids.compared)}.{/if}</p>
        {/if}
        <label class="choice"><input type="checkbox" bind:checked={grids} /> Import beat grids</label>
        <p class="note">Booth’s analysis has been more accurate than rekordbox’s in our testing. Tick this if you’ve corrected grids by hand in rekordbox and want to keep them.</p>

        <label class="choice"><input type="checkbox" bind:checked={cues} /> Import cues and loops</label>
        <label class="choice sub" class:dim={subDisabled}>
          <input type="checkbox" checked={subChecked} disabled={subDisabled} onchange={(e) => (cuesGrid = e.currentTarget.checked)} />
          Also use rekordbox’s grid on these tracks
        </label>
        {#if !cues && offer.cueSets.removedIfOff}
          <p class="note warn">This removes the {n(offer.cueSets.removedIfOff)} cue set{s(offer.cueSets.removedIfOff)} brought over from rekordbox. Cues you’ve edited in Booth stay.</p>
        {/if}
      </fieldset>

      <div class="actions">
        {#if onClose}<button class="button secondary" onclick={onClose}>Cancel</button>{/if}
        <button class="button primary" onclick={next} disabled={!ready}>{kind === 'none' ? 'Import' : 'Next'}</button>
      </div>
    {/if}
  </div>
{/snippet}

{#if inline}{@render body()}{:else}<Modal title="Import from rekordbox" onClose={() => onClose?.()}>{@render body()}</Modal>{/if}

<style>
  p { margin: 0 0 8px; line-height: 1.5; }
  .step:focus { outline: none; }
  legend { padding: 0; margin-bottom: 8px; color: var(--text); font-weight: 600; }
  .option { display: flex; gap: 8px; align-items: flex-start; margin-bottom: 6px; line-height: 1.5; color: var(--text-muted); cursor: pointer; }
  .option em { font-style: normal; color: var(--text); }
  .option input { flex: none; margin: 3px 0 0; accent-color: var(--accent); }
  .counts { margin-top: 10px; min-height: 26px; }
  .counts p { margin-bottom: 4px; color: var(--text); }
  .working { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 20px 0 10px; }
  .working p { margin: 0 0 6px; }
  .spinner { width: 24px; height: 24px; margin-bottom: 12px; border: 3px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 4s; } }
  .step :global(.import) { margin: 0; padding: 0; border: 0; }
  /* Bringing them in is what this step is asking. */
  .step :global(.import .actions button:not(.link)) { height: 28px; padding: 0 12px; font-weight: 500; background: var(--bg); border-color: var(--accent); color: var(--accent); }
  .back { margin-top: 10px; background: none; border: 0; padding: 0; color: var(--text-subtle); text-decoration: underline; cursor: pointer; font: inherit; }
  .muted, .counts .muted { color: var(--text-subtle); }
  p.problem { color: var(--danger); }
  fieldset { border: 0; padding: 0; margin: 16px 0 0; min-width: 0; }
  fieldset.bring { margin-top: 0; }
  .choice { display: flex; align-items: center; gap: 8px; line-height: 1.6; color: var(--text); cursor: pointer; }
  .choice input { accent-color: var(--accent); }
  .choice.sub { margin-left: 24px; }
  .choice.dim { color: var(--text-subtle); cursor: default; }
  .note { margin: 2px 0 12px 24px; font-size: 11px; color: var(--text-subtle); }
  .note.warn { margin-top: 6px; color: var(--text); }
  .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
  .button {
    display: inline-flex; align-items: center; height: 28px; padding: 0 12px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.primary { background: var(--bg); border-color: var(--accent); color: var(--accent); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
