<script lang="ts">
  /** The Analysis icon's popover: progress and time left, what failed and why, and the two switches. */
  import HubRow from '../hub/HubRow.svelte';
  import HubToggle from '../hub/HubToggle.svelte';
  import { analysisDurationLabel } from '$lib/hub';
  import { FAILURE_TEXT } from '$lib/analysisFailures';
  import { analysis } from '$lib/stores/analysis.svelte';

  let { openSettings }: {
    /** The modal with the full failure list and the battery option. */
    openSettings: () => void;
  } = $props();

  const status = $derived(analysis.status);
  const going = $derived(analysis.going);
  const eta = $derived(analysis.eta);
  const reasons = $derived(analysis.reasons);
  // Files still to analyze: failed ones are left out, the failures row covers them (BOO-265).
  const notYet = $derived(status ? Math.max(0, status.library - status.analysed - status.failed) : 0);
  const n = (x: number) => x.toLocaleString();
  // Why a whole-library run is idle with files left (BOO-248): it used to say "carries on after the next sync" whatever the reason.
  const idleWhy = $derived.by(() => {
    if (!status || !status.ffmpeg) return undefined; // The row below says so.
    if (status.model === 'downloading') return 'Starts once beat-grid analysis is set up';
    return 'Carries on after the next sync';
  });
</script>

<header>
  <h2>Analysis</h2>
  <button class="gear" aria-label="Analysis settings" title="Analysis settings" onclick={openSettings}>⚙</button>
</header>
{#if !status}
  <p class="muted">Loading…</p>
{:else}
  {#if status.analysed === 0}
    <p class="why">Booth analyzes BPM, beat grids and waveforms. In our testing it’s been more accurate than rekordbox.</p>
  {/if}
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
        onClick={openSettings}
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
    <div class="bar" role="progressbar" aria-label="Analysis progress" aria-valuemin="0" aria-valuemax={status.total} aria-valuenow={status.done}>
      <i style:width="{Math.min(100, (status.done / Math.max(1, status.total)) * 100)}%"></i>
    </div>
  {/if}
  {#if (status.library > 0 && (notYet > 0 || status.scope === 'library')) || going}
    <ul>
      {#if status.library > 0 && (notYet > 0 || status.scope === 'library')}
        <HubToggle
          text="Analyze the whole library"
          small="{notYet > 0 ? `${n(notYet)} files left: ${analysisDurationLabel(notYet)} in the background. ` : ''}Runs while Booth is open and uses battery.{going ? '' : ' Once it starts, you can speed it up.'}"
          on={status.scope === 'library'}
          disabled={analysis.busy}
          onChange={(on) => void analysis.save({ scope: on ? 'library' : 'requested' })}
        />
      {/if}
      {#if going}
        <HubToggle
          text="Analyze faster"
          small="{status.mode === 'normal' && status.fastWorkers > 1 ? `Done in ${analysisDurationLabel(Math.ceil((status.total - status.done) / status.fastWorkers))} with it on. ` : ''}Uses more power: fans may spin up and the battery drains faster."
          on={status.mode === 'fast'}
          disabled={analysis.busy}
          onChange={(on) => void analysis.save({ mode: on ? 'fast' : 'normal' })}
        />
      {/if}
    </ul>
  {/if}
{/if}

<style>
  header { display: flex; align-items: center; justify-content: space-between; min-height: 26px; }
  .gear { width: 26px; height: 26px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--text-muted); font-size: 15px; }
  .gear:hover { background: var(--bg-raised); color: var(--text); }
  ul { margin: 0; padding: 0; }
  .muted { color: var(--text-subtle); font-size: 12px; margin: 8px 0 0; }
  .why { color: var(--text-muted); font-size: 12.5px; line-height: 1.45; margin: 6px 0 4px; }
  .bar { height: 4px; background: var(--bg-input); border-radius: 2px; overflow: hidden; margin: 4px 0 10px; }
  .bar i { display: block; height: 100%; background: var(--tone); }
</style>
