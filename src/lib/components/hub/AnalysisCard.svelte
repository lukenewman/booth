<script lang="ts">
  import { onMount } from 'svelte';
  import HubCard from './HubCard.svelte';
  import HubRow from './HubRow.svelte';
  import HubToggle from './HubToggle.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { analysisDurationLabel, analysisEtaMinutes } from '$lib/hub';
  import { FAILURE_TEXT, type FailureReason } from '$lib/analysisFailures';

  interface Status {
    total: number;
    done: number;
    running: number;
    mode: 'normal' | 'fast';
    fastWorkers: number;
    scope: 'requested' | 'library';
    gridsSupported: boolean;
    model: 'ready' | 'downloading' | 'unavailable';
    modelError?: string | null;
    analysed: number;
    library: number;
    failed: number;
    ffmpeg: boolean;
  }

  let status = $state<Status | null>(null);
  /** Why files failed, biggest reasons first, fetched only when some did (BOO-265). */
  let reasons = $state<{ reason: FailureReason; count: number }[]>([]);
  let busy = $state(false);
  // The ETA is measured here: the first progress this card saw while running, and the latest.
  let first = $state<{ at: number; done: number } | null>(null);

  // Progress is the current run's (what was asked for, or the whole library), not the library's.
  const going = $derived(!!status && status.running > 0 && status.done < status.total);
  const eta = $derived(going && status ? analysisEtaMinutes(first, { at: Date.now(), done: status.done, total: status.total }) : null);
  // Files still to analyze: failed ones are left out, the failures row covers them (BOO-265).
  const notYet = $derived(status ? Math.max(0, status.library - status.analysed - status.failed) : 0);
  const n = (x: number) => x.toLocaleString();
  // Why a whole-library run is idle with files left (BOO-248): it used to say "carries on after the next sync" whatever the reason.
  const idleWhy = $derived.by(() => {
    if (!status || !status.ffmpeg) return undefined; // The row below says so.
    if (status.model === 'downloading') return 'Starts once beat-grid analysis is set up';
    return 'Carries on after the next sync';
  });

  async function load() {
    try {
      status = await fetch('/api/analysis').then((r) => r.json());
    } catch { return; }
    if (status && status.failed > 0) {
      fetch('/api/analysis/failures?summary=1').then((r) => r.json())
        .then((b: { groups: { reason: FailureReason; count: number }[] }) => (reasons = [...b.groups].sort((x, y) => y.count - x.count)))
        .catch(() => {});
    } else reasons = [];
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
  why="Booth analyzes BPM, beat grids and waveforms. In our testing it’s been more accurate than rekordbox."
  onGear={() => hub.open('analysis')}
  gearLabel="Analysis settings"
>
  {#if !status}
    <p class="muted">Loading…</p>
  {:else}
    <ul>
      {#if status.library === 0}
        <HubRow mark="later" text="Nothing to analyze yet" />
      {:else if going}
        <HubRow mark="current" text="Analyzing {n(status.done)} of {n(status.total)} files{eta !== null ? ` · about ${eta} ${eta === 1 ? 'minute' : 'minutes'} left` : ''}" />
      {:else if notYet === 0}
        <HubRow mark="done" text={status.failed ? `${n(status.analysed)} of ${n(status.library)} files analyzed` : `All ${n(status.library)} files analyzed`} />
      {:else if status.scope === 'library'}
        <HubRow mark="later" text="Analyzed {n(status.analysed)} of {n(status.library)} files" small={idleWhy} />
      {:else}
        <HubRow
          mark={status.analysed > 0 ? 'done' : 'later'}
          text={status.analysed > 0 ? `${n(status.analysed)} of ${n(status.library)} files analyzed` : 'Nothing analyzed yet'}
          small="Analyze a track, release or playlist from its page. Tracks headed to a stick are analyzed on their own."
        />
      {/if}
      {#if status.failed > 0}
        <HubRow
          mark="needs"
          text="{n(status.failed)} {status.failed === 1 ? 'file' : 'files'} couldn’t be analyzed"
          small={reasons.length ? reasons.slice(0, 3).map((r) => `${n(r.count)} ${FAILURE_TEXT[r.reason].short}`).join(' · ') + (reasons.length > 3 ? ' · …' : '') : null}
          onClick={() => hub.open('analysis')}
        />
      {/if}
      {#if !status.ffmpeg}
        <HubRow mark="needs" text="Analysis can’t find ffmpeg" small="It comes with Booth; reinstalling Booth puts it back." />
      {/if}
      {#if !status.gridsSupported}
        <HubRow mark="needs" text="Beat grids need a Mac with Apple silicon" small="This Mac gets waveforms and BPM." />
      {:else if status.model === 'unavailable' && status.modelError}
        <HubRow mark="needs" text="Beat grids couldn’t be set up" small="Booth couldn’t download what it needs for them. It tries again next time it opens and adds grids then; until then, files get waveforms and BPM." />
      {/if}
    </ul>
    {#if going}
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={status.total} aria-valuenow={status.done}>
        <i style:width="{Math.min(100, (status.done / Math.max(1, status.total)) * 100)}%"></i>
      </div>
    {/if}
    {#if (status.library > 0 && (notYet > 0 || status.scope === 'library')) || going}
      <ul class="opts">
        {#if status.library > 0 && (notYet > 0 || status.scope === 'library')}
          <HubToggle
            text="Analyze the whole library"
            small="{notYet > 0 ? `${n(notYet)} files left: ${analysisDurationLabel(notYet)} in the background. ` : ''}Runs while Booth is open and uses battery.{going ? '' : ' Once it starts, you can speed it up.'}"
            on={status.scope === 'library'}
            disabled={busy}
            onChange={(on) => void save({ scope: on ? 'library' : 'requested' })}
          />
        {/if}
        {#if going}
          <HubToggle
            text="Analyze faster"
            small="{status.mode === 'normal' && status.fastWorkers > 1 ? `Done in ${analysisDurationLabel(Math.ceil((status.total - status.done) / status.fastWorkers))} with it on. ` : ''}Uses more power: fans may spin up and the battery drains faster."
            on={status.mode === 'fast'}
            disabled={busy}
            onChange={(on) => void save({ mode: on ? 'fast' : 'normal' })}
          />
        {/if}
      </ul>
    {/if}
  {/if}
</HubCard>

<style>
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; }
  .bar { height: 4px; background: var(--bg-input); border-radius: 2px; overflow: hidden; margin: 4px 0 10px; }
  .bar i { display: block; height: 100%; background: #4fb3a9; }
  .opts { margin: 0; padding: 0; }
</style>
