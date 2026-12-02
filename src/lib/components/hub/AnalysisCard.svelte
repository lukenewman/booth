<script lang="ts">
  import { onMount } from 'svelte';
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { analysisDurationLabel, analysisEtaMinutes } from '$lib/hub';

  interface Status {
    total: number;
    done: number;
    running: number;
    mode: 'normal' | 'fast';
    scope: 'requested' | 'library';
    gridsSupported: boolean;
    model: 'ready' | 'downloading' | 'unavailable';
    modelError?: string | null;
    analysed: number;
    library: number;
    source: 'booth' | 'rekordbox';
    rekordboxConnected: boolean;
  }

  let status = $state<Status | null>(null);
  let busy = $state(false);
  // The ETA is measured here: the first progress this card saw while running, and the latest.
  let first = $state<{ at: number; done: number } | null>(null);

  // Progress is the current run's (what was asked for, or the whole library), not the library's.
  const going = $derived(!!status && status.running > 0 && status.done < status.total);
  const eta = $derived(going && status ? analysisEtaMinutes(first, { at: Date.now(), done: status.done, total: status.total }) : null);
  const notYet = $derived(status ? Math.max(0, status.library - status.analysed) : 0);
  const n = (x: number) => x.toLocaleString();

  async function load() {
    try {
      status = await fetch('/api/analysis').then((r) => r.json());
    } catch { return; }
    if (status && status.running > 0 && status.done < status.total) {
      if (!first || status.done < first.done) first = { at: Date.now(), done: status.done };
    } else {
      first = null; // paused or done: start measuring afresh next time
    }
  }

  async function save(change: { mode?: 'normal' | 'fast'; scope?: 'requested' | 'library' }) {
    busy = true;
    try {
      status = await fetch('/api/analysis', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) }).then((r) => r.json());
    } finally {
      busy = false;
    }
  }

  // Every 5 s while running; every 30 s otherwise, so a sync that starts analysis shows up.
  let lastLoad = 0;
  onMount(() => {
    void load().then(() => (lastLoad = Date.now()));
    const t = setInterval(() => {
      if (going || Date.now() - lastLoad >= 30_000) { lastLoad = Date.now(); void load(); }
    }, 5000);
    return () => clearInterval(t);
  });
  // A modal closing (fast mode changed in the panel, a source connected) refreshes the card.
  $effect(() => {
    if (hub.closedCount > 0) { lastLoad = Date.now(); void load(); }
  });
</script>

<HubCard
  tone="analysis"
  title="Analysis"
  why="Booth works out BPM, beat grids and waveforms itself, for the tracks you choose and everything headed to a stick."
  onGear={() => hub.open('analysis')}
  gearLabel="Analysis settings"
>
  {#if !status}
    <p class="muted">Loading…</p>
  {:else}
    <ul>
      {#if status.library === 0}
        <HubRow mark="later" text="Nothing to analyse yet" />
      {:else if going}
        <HubRow mark="current" text="Analysing {n(status.done)} of {n(status.total)} files{eta !== null ? ` · about ${eta} ${eta === 1 ? 'minute' : 'minutes'} left` : ''}" />
      {:else if notYet === 0}
        <HubRow
          mark="done"
          text="All {n(status.library)} files analysed"
          small={status.rekordboxConnected ? (status.source === 'rekordbox' ? 'rekordbox’s analysis leads' : 'Booth’s analysis leads') : null}
        />
      {:else if status.scope === 'library'}
        <HubRow mark="later" text="Analysed {n(status.analysed)} of {n(status.library)} files" small="Carries on after the next sync" />
      {:else}
        <HubRow
          mark={status.analysed > 0 ? 'done' : 'later'}
          text={status.analysed > 0 ? `${n(status.analysed)} of ${n(status.library)} files analysed` : 'Nothing analysed yet'}
          small="Analyse a track, release or playlist from its page. Tracks headed to a stick are analysed on their own."
        />
      {/if}
      {#if status.model === 'unavailable' && status.modelError}
        <HubRow mark="needs" text="Beat grids aren’t available on this Mac yet" />
      {/if}
      {#if !status.gridsSupported}
        <HubRow mark="needs" text="This Mac gets waveforms and BPM, not beat grids" />
      {/if}
    </ul>
    {#if going}
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={status.total} aria-valuenow={status.done}>
        <i style:width="{Math.min(100, (status.done / Math.max(1, status.total)) * 100)}%"></i>
      </div>
    {/if}
    {#if status.library > 0 && (notYet > 0 || status.scope === 'library')}
      <label class="fast">
        <input type="checkbox" checked={status.scope === 'library'} disabled={busy} onchange={(e) => void save({ scope: e.currentTarget.checked ? 'library' : 'requested' })} />
        <span>Analyse the whole library <small>{notYet > 0 ? `${n(notYet)} files left: ${analysisDurationLabel(notYet)} in the background. ` : ''}Runs while Booth is open and uses battery.</small></span>
      </label>
    {/if}
    {#if going}
      <label class="fast">
        <input type="checkbox" checked={status.mode === 'fast'} disabled={busy} onchange={(e) => void save({ mode: e.currentTarget.checked ? 'fast' : 'normal' })} />
        <span>Fast mode <small>Uses more power: fans may spin up and the battery drains faster.</small></span>
      </label>
    {/if}
  {/if}
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; }
  .bar { height: 4px; background: var(--bg-input); border-radius: 2px; overflow: hidden; margin: 4px 0 10px; }
  .bar i { display: block; height: 100%; background: #4fb3a9; }
  .fast { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; cursor: pointer; margin-top: 6px; }
  .fast input { margin-top: 3px; }
  .fast small { display: block; color: var(--text-subtle); font-size: 12px; }
</style>
