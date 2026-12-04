<script lang="ts">
  /**
   * The rekordbox import dialog (BOO-146): what the export holds, how Booth's and rekordbox's
   * grids compare, and the two choices. Nothing is imported until you press Import.
   */
  import { onMount } from 'svelte';
  import Modal from './Modal.svelte';

  interface Preview {
    path: string;
    modifiedAt: string;
    entries: number;
    matched: number;
    unmatchedCount: number;
    cueSets: { added: number; changed: number; keptMine: number; removedIfOff: number };
    grids: { disagree: number; compared: number };
    choices: { grids: boolean; cues: boolean; cuesGrid: boolean };
    saved: boolean;
  }

  let { onClose, onImported }: { onClose: () => void; onImported: () => void } = $props();

  let preview = $state<Preview | null>(null);
  let loadProblem = $state<string | null>(null);
  let problem = $state<string | null>(null);
  let busy = $state(false);
  let grids = $state(false);
  let cues = $state(true);
  let cuesGrid = $state(true);

  const PROBLEMS: Record<string, string> = {
    not_connected: 'Booth isn’t connected to rekordbox.',
    missing: 'The export isn’t there any more. In rekordbox: File → Export Collection in xml format.',
    no_permission: 'macOS won’t let Booth read the export.',
    not_an_export: 'Booth couldn’t read the export. Export it again from rekordbox (File → Export Collection in xml format).',
    import_failed: 'The import didn’t finish, and nothing was changed. Try again.',
  };
  const say = (b: { problem?: string } | null) => PROBLEMS[b?.problem ?? ''] ?? 'Something went wrong.';

  onMount(async () => {
    const res = await fetch('/api/rekordbox/import').catch(() => null);
    const body = await res?.json().catch(() => null);
    if (!res?.ok) { loadProblem = say(body); return; }
    preview = body;
    ({ grids, cues, cuesGrid } = body.choices);
  });

  // While grids is on, rekordbox's grid is on every track it analysed, so the sub-option holds anyway.
  const subChecked = $derived(grids ? true : cues ? cuesGrid : false);
  const subDisabled = $derived(grids || !cues);

  async function runImport() {
    busy = true;
    problem = null;
    try {
      const res = await fetch('/api/rekordbox/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grids, cues, cuesGrid }),
      });
      if (!res.ok) { problem = say(await res.json().catch(() => null)); return; }
      onImported();
      onClose();
    } catch {
      problem = 'Something went wrong.';
    } finally {
      busy = false;
    }
  }

  const n = (x: number) => x.toLocaleString();
  const s = (x: number) => (x === 1 ? '' : 's');
</script>

<Modal title="Import from rekordbox" {onClose}>
  {#if loadProblem}
    <p class="problem" role="alert">{loadProblem}</p>
  {:else if !preview}
    <p class="muted">Reading the export…</p>
  {:else}
    {@const changedSets = preview.cueSets.added + preview.cueSets.changed}
    <p class="lead">{n(preview.matched)} track{s(preview.matched)} in Booth, {n(changedSets)} cue set{s(changedSets)} new or changed{#if preview.unmatchedCount}<span class="muted">{` · ${n(preview.unmatchedCount)} not in Booth`}</span>{/if}</p>
    {#if preview.grids.compared}
      <p class="lead">Booth and rekordbox disagree on {n(preview.grids.disagree)} of your {n(preview.grids.compared)} track{s(preview.grids.compared)}’ grids.</p>
    {/if}

    <fieldset disabled={busy}>
      <label class="choice"><input type="checkbox" bind:checked={grids} /> Import beat grids</label>
      <p class="note">Booth’s analysis has been more accurate than rekordbox’s in our testing. Tick this if you’ve corrected grids by hand in rekordbox and want to keep them.</p>

      <label class="choice"><input type="checkbox" bind:checked={cues} /> Import cues and loops</label>
      <label class="choice sub" class:dim={subDisabled}>
        <input type="checkbox" checked={subChecked} disabled={subDisabled} onchange={(e) => (cuesGrid = e.currentTarget.checked)} />
        Also use rekordbox’s grid on these tracks
      </label>
      {#if !cues && preview.cueSets.removedIfOff}
        <p class="note warn">This removes the {n(preview.cueSets.removedIfOff)} cue set{s(preview.cueSets.removedIfOff)} brought over from rekordbox. Cues you’ve edited in Booth stay.</p>
      {/if}
    </fieldset>

    {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
    <div class="actions">
      <button class="button secondary" onclick={onClose} disabled={busy}>Cancel</button>
      <button class="button primary" onclick={runImport} disabled={busy}>{busy ? 'Importing…' : 'Import'}</button>
    </div>
  {/if}
</Modal>

<style>
  p { margin: 0 0 8px; line-height: 1.5; }
  .lead { color: var(--text); }
  .muted { color: var(--text-subtle); }
  .problem { color: var(--danger); }
  fieldset { border: 0; padding: 0; margin: 14px 0 0; }
  .choice { display: flex; align-items: center; gap: 8px; line-height: 1.6; color: var(--text); cursor: pointer; }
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
