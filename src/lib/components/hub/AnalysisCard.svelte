<script lang="ts">
  import { onMount } from 'svelte';
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { analysisEtaMinutes } from '$lib/hub';

  interface Status {
    running: number;
    mode: 'normal' | 'fast';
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

  const going = $derived(!!status && status.running > 0 && status.analysed < status.library);
  const eta = $derived(going && status ? analysisEtaMinutes(first, { at: Date.now(), done: status.analysed, total: status.library }) : null);
  const n = (x: number) => x.toLocaleString();

  async function load() {
    try {
      status = await fetch('/api/analysis').then((r) => r.json());
    } catch { return; }
    if (status && status.running > 0 && status.analysed < status.library) {
      if (!first || status.analysed < first.done) first = { at: Date.now(), done: status.analysed };
    } else {
      first = null; // paused or done: start measuring afresh next time
    }
  }

  async function setFast(on: boolean) {
    busy = true;
    try {
      status = await fetch('/api/analysis', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: on ? 'fast' : 'normal' }) }).then((r) => r.json());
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
  why="Booth works out BPM, beat grids and waveforms itself, so your sticks have them without rekordbox."
  onGear={() => hub.open('analysis')}
  gearLabel="Analysis settings"
>
  {#if !status}
    <p class="muted">Loading…</p>
  {:else}
    <ul>
      {#if status.library === 0}
        <HubRow mark="later" text="Nothing to analyse yet" />
      {:else if status.analysed >= status.library}
        <HubRow
          mark="done"
          text="All {n(status.library)} files analysed"
          small={status.rekordboxConnected ? (status.source === 'rekordbox' ? 'rekordbox’s analysis leads' : 'Booth’s analysis leads') : null}
        />
      {:else if going}
        <HubRow mark="current" text="Analysing {n(status.analysed)} of {n(status.library)} files{eta !== null ? ` · about ${eta} ${eta === 1 ? 'minute' : 'minutes'} left` : ''}" />
      {:else}
        <HubRow mark="later" text="Analysed {n(status.analysed)} of {n(status.library)} files" small="Carries on after the next sync" />
      {/if}
      {#if status.model === 'unavailable' && status.modelError}
        <HubRow mark="needs" text="Beat grids aren’t available on this Mac yet" />
      {/if}
      {#if !status.gridsSupported}
        <HubRow mark="needs" text="This Mac gets waveforms and BPM, not beat grids" />
      {/if}
    </ul>
    {#if status.library > 0 && status.analysed < status.library}
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={status.library} aria-valuenow={status.analysed}>
        <i style:width="{Math.min(100, (status.analysed / status.library) * 100)}%"></i>
      </div>
      <label class="fast">
        <input type="checkbox" checked={status.mode === 'fast'} disabled={busy} onchange={(e) => void setFast(e.currentTarget.checked)} />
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
  .fast { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; cursor: pointer; }
  .fast input { margin-top: 3px; }
  .fast small { display: block; color: var(--text-subtle); font-size: 12px; }
</style>
