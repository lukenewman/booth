<script lang="ts">
  /**
   * Booth's own analysis of the library (tempo, beat grids, waveforms): how far
   * it has got, and fast mode. Opens from the Analysis card in Your library.
   */
  import { onMount } from 'svelte';
  import { analysisDurationLabel } from '$lib/hub';

  interface Status {
    total: number;
    done: number;
    running: number;
    mode: 'normal' | 'fast';
    scope: 'requested' | 'library';
    onBattery: boolean;
    batteryOverride: boolean;
    gridsSupported: boolean;
    model: 'ready' | 'downloading' | 'unavailable';
    modelProgress?: { bytes: number; total: number };
    modelError?: string;
    analysed: number;
    library: number;
  }

  let status = $state<Status | null>(null);
  let busy = $state(false);

  async function load() {
    status = await fetch('/api/analysis').then((r) => r.json()).catch(() => status);
  }

  async function save(change: Partial<Pick<Status, 'mode' | 'batteryOverride' | 'scope'>>) {
    busy = true;
    try {
      status = await fetch('/api/analysis', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(change),
      }).then((r) => r.json());
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    void load();
    const timer = setInterval(() => {
      if (!status || status.running > 0 || status.model === 'downloading') void load();
    }, 5000);
    return () => clearInterval(timer);
  });

  const n = (x: number) => x.toLocaleString();
  const mb = (b: number) => Math.round(b / 1e6);
</script>

<section class="analysis">
  <div class="line"><span class="label">Analysis</span></div>
  {#if status}
    {#if status.model === 'downloading'}
      <div class="line muted">
        Downloading the analysis model…{#if status.modelProgress?.total} {mb(status.modelProgress.bytes)} MB of {mb(status.modelProgress.total)} MB{/if}
      </div>
    {:else if status.library === 0}
      <div class="line muted">No audio files to analyze yet.</div>
    {:else if status.analysed >= status.library}
      <div class="line">All {n(status.library)} tracks analyzed</div>
    {:else if status.running > 0 && status.done < status.total}
      <div class="line">Analyzing {n(status.done)} of {n(status.total)} files<span class="muted"> · {n(status.analysed)} of {n(status.library)} analyzed in all</span></div>
    {:else}
      <div class="line">Analyzed {n(status.analysed)} of {n(status.library)} tracks</div>
    {/if}
    {#if status.library > 0}
      <label class="check">
        <input type="checkbox" checked={status.scope === 'library'} disabled={busy}
          onchange={(e) => save({ scope: e.currentTarget.checked ? 'library' : 'requested' })} />
        Analyse the whole library
      </label>
      <p class="note">
        {#if status.scope === 'library'}Every track gets analyzed in the background, new ones after each sync.{:else}Off: Booth analyzes the tracks, releases and playlists you ask for, and anything headed to a stick.{/if}
        {#if status.library > status.analysed} {n(status.library - status.analysed)} files left would take {analysisDurationLabel(status.library - status.analysed)} and use battery.{/if}
      </p>
    {/if}
    {#if status.model === 'unavailable' && status.modelError}
      <p class="problem">Beat grids are waiting: {status.modelError}. Waveforms carry on.</p>
    {/if}
    {#if !status.gridsSupported}
      <p class="note">Beat grids need an Apple Silicon Mac. This Mac gets waveforms only.</p>
    {/if}

    <label class="check">
      <input type="checkbox" checked={status.mode === 'fast'} disabled={busy}
        onchange={(e) => save({ mode: e.currentTarget.checked ? 'fast' : 'normal' })} />
      Analyse faster
    </label>
    {#if status.mode === 'fast'}
      <p class="note">Uses several CPU cores at once: the fans will run, the laptop gets hot, and the battery drains fast. On battery it stays at one core unless you allow it.</p>
      <label class="check sub">
        <input type="checkbox" checked={status.batteryOverride} disabled={busy}
          onchange={(e) => save({ batteryOverride: e.currentTarget.checked })} />
        Allow on battery{#if status.onBattery && !status.batteryOverride}<span class="muted"> (on battery now: one core)</span>{/if}
      </label>
    {/if}
  {/if}
</section>

<style>
  .analysis { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
  .line { line-height: 1.6; }
  .label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .muted { color: var(--text-subtle); }
  p { margin: 0 0 8px; line-height: 1.5; color: var(--text-muted); }
  .note { margin-top: 2px; font-size: 11px; color: var(--text-subtle); }
  .problem { color: var(--danger); margin-top: 4px; }
  .check { display: flex; align-items: center; gap: 6px; line-height: 1.8; color: var(--text); cursor: pointer; }
  .check.sub { padding-left: 20px; }
  input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
