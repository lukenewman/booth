<script lang="ts">
  /**
   * Booth's own analysis of the library (tempo, beat grids, waveforms): how far
   * it has got, and fast mode. Phone-width Sources only; the desktop has the title bar's Analysis popover.
   */
  import { onMount } from 'svelte';
  import { analysisSpanFor } from '$lib/hub';
  import { fasterEstimate } from '$lib/analysisView';
  import { FAILURE_TEXT, RETRYABLE, type FailureReason } from '$lib/analysisFailures';

  interface FailureGroup {
    reason: FailureReason;
    count: number;
    tracks: { trackId: string; title: string; artist: string; path: string; error: string }[];
  }

  interface Status {
    total: number;
    done: number;
    running: number;
    mode: 'normal' | 'fast';
    fastWorkers: number;
    maxWorkers: number;
    scope: 'requested' | 'library';
    onBattery: boolean;
    batteryOverride: boolean;
    gridsSupported: boolean;
    model: 'ready' | 'downloading' | 'unavailable';
    modelProgress?: { bytes: number; total: number };
    modelError?: string;
    analysed: number;
    library: number;
    failed: number;
  }

  let status = $state<Status | null>(null);
  let busy = $state(false);
  /** Files that couldn't be analyzed, by reason (BOO-265). */
  let failures = $state<FailureGroup[]>([]);
  let retrying = $state<FailureReason | null>(null);

  async function load() {
    status = await fetch('/api/analysis').then((r) => r.json()).catch(() => status);
  }

  async function loadFailures() {
    failures = await fetch('/api/analysis/failures').then((r) => r.json()).then((b) => b.groups).catch(() => failures);
  }

  async function retry(reason: FailureReason) {
    retrying = reason;
    try {
      failures = await fetch('/api/analysis/failures', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ retry: reason }) })
        .then((r) => r.json()).then((b) => b.groups);
      await load();
    } finally {
      retrying = null;
    }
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
    void loadFailures();
    const timer = setInterval(() => {
      if (!status || status.running > 0 || status.model === 'downloading') void load();
    }, 5000);
    return () => clearInterval(timer);
  });

  const n = (x: number) => x.toLocaleString();
  const mb = (b: number) => Math.round(b / 1e6);
  // Failed files aren't left to do: the list below says why (BOO-265).
  const left = $derived(status ? Math.max(0, status.library - status.analysed - (status.failed ?? 0)) : 0);
  // A run under way is what faster would speed up; otherwise, everything left.
  const faster = $derived(status && fasterEstimate(status, status.running > 0 && status.done < status.total ? status.total - status.done : left));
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
        {#if left > 0} {n(left)} files left would take about {analysisSpanFor(left)} and use battery.{/if}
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
    {#if faster}<p class="note">{faster}</p>{/if}
    {#if status.mode === 'fast'}
      <p class="note">Uses several CPU cores at once: the fans will run, the laptop gets hot, and the battery drains fast. On battery it stays at one core unless you allow it.</p>
      <label class="check sub">
        <input type="checkbox" checked={status.batteryOverride} disabled={busy}
          onchange={(e) => save({ batteryOverride: e.currentTarget.checked })} />
        Allow on battery{#if status.onBattery && !status.batteryOverride}<span class="muted"> (on battery now: one core)</span>{/if}
      </label>
    {/if}

    {#if failures.length}
      <div class="failures">
        <div class="line"><span class="label">Couldn’t analyze</span></div>
        {#each failures as g (g.reason)}
          <details class="group">
            <summary><span class="title">{FAILURE_TEXT[g.reason].title}</span> <span class="muted">{n(g.count)} {g.count === 1 ? 'track' : 'tracks'}</span></summary>
            <p class="note">{FAILURE_TEXT[g.reason].why}</p>
            {#if RETRYABLE.includes(g.reason)}
              <button class="link" disabled={retrying !== null} onclick={() => void retry(g.reason)}>{retrying === g.reason ? 'Trying again…' : 'Try again'}</button>
            {/if}
            <ul class="tracks">
              {#each g.tracks as t (t.trackId)}
                <li title="{t.path}{g.reason === 'other' || g.reason === 'damaged' || g.reason === 'unsupported' ? `\n${t.error}` : ''}">{t.artist ? `${t.artist} – ` : ''}{t.title}</li>
              {/each}
            </ul>
          </details>
        {/each}
      </div>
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
  .failures { margin: 10px 0 12px; }
  .group { margin: 2px 0; }
  .group summary { cursor: pointer; line-height: 1.8; }
  .group .title { color: var(--text); }
  .group .note { margin: 0 0 4px 14px; }
  .group .link { margin-left: 14px; border: 0; background: none; padding: 0; color: var(--accent-strong); cursor: pointer; font: inherit; font-size: 12px; }
  .group .link:hover:not(:disabled) { text-decoration: underline; }
  .tracks { list-style: none; margin: 4px 0 6px 14px; padding: 0; max-height: 180px; overflow-y: auto; font-size: 12px; color: var(--text-muted); }
  .tracks li { line-height: 1.6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .check { display: flex; align-items: center; gap: 6px; line-height: 1.8; color: var(--text); cursor: pointer; }
  .check.sub { padding-left: 20px; }
  input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
