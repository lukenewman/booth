<script lang="ts">
  /**
   * The Analysis icon's popover, and everything there is to set about analysis: where it stands,
   * whether it works through the library by itself, how fast, and what failed and why. Failures
   * come last, so opening a long list never moves the switches.
   */
  import { onMount, untrack } from 'svelte';
  import HubRow from '../hub/HubRow.svelte';
  import HubToggle from '../hub/HubToggle.svelte';
  import { analysisView } from '$lib/analysisView';
  import { FAILURE_TEXT, RETRYABLE, type FailureReason } from '$lib/analysisFailures';
  import { analysis } from '$lib/stores/analysis.svelte';

  const status = $derived(analysis.status);
  const view = $derived(status && analysisView(status, analysis.eta));
  const failed = $derived(status?.failed ?? 0);
  const n = (x: number) => x.toLocaleString();

  onMount(() => void analysis.load());

  // The tracks behind the count, read again when it changes or a run starts or ends: a retried file can fail for another reason.
  $effect(() => {
    void analysis.going;
    if (failed > 0) untrack(() => void analysis.loadFailures());
  });

  // Reasons whose stored error says more than the explanation does.
  const SAYS_MORE: FailureReason[] = ['other', 'damaged', 'unsupported'];
</script>

<h2>Analysis</h2>
{#if !status || !view}
  <p>Loading…</p>
{:else}
  {#if view.status}
    <div class="now">
      {view.status.text}
      {#if view.status.progress}
        <div class="bar" role="progressbar" aria-label="Analysis progress" aria-valuemin="0" aria-valuemax={view.status.progress.max} aria-valuenow={view.status.progress.value}>
          <i style:width="{Math.min(100, (view.status.progress.value / Math.max(1, view.status.progress.max)) * 100)}%"></i>
        </div>
      {/if}
      {#if view.status.small}<small>{view.status.small}</small>{/if}
    </div>
  {/if}
  {#if view.intro}
    <p>Booth analyzes BPM, key, beat grids and waveforms, for browsing your library and for CDJs when you play from USB.</p>
    {#if view.intro === 'full' && view.switches}
      <p>Analyze playlists, releases and tracks from their pages, or turn on “Analyze automatically” to do everything in the background. Tracks synced to a stick are always analyzed.</p>
    {/if}
  {/if}
  <ul>
    {#if !status.ffmpeg}
      <HubRow mark="needs" text="Analysis can’t find ffmpeg" small="It comes with Booth; reinstalling Booth puts it back." />
    {/if}
    {#if !status.gridsSupported}
      <HubRow mark="needs" text="Beat grids need a Mac with Apple silicon" small="This Mac gets waveforms, BPM and key." />
    {:else if status.model === 'unavailable' && status.modelError}
      <HubRow mark="needs" text="Beat grids couldn’t be set up" small="Booth couldn’t download what it needs for them. It tries again next time it opens and adds grids then; until then, files get waveforms, BPM and key." />
    {/if}
  </ul>
  {#if view.switches}
    <ul>
      <HubToggle
        text="Analyze automatically"
        small={view.auto}
        on={status.scope === 'library'}
        onChange={(on) => void analysis.save({ scope: on ? 'library' : 'requested' })}
      />
      <HubToggle
        text="Analyze faster"
        small={view.faster.small}
        on={status.mode === 'fast'}
        disabled={view.faster.disabled}
        onChange={(on) => void analysis.save({ mode: on ? 'fast' : 'normal' })}
      />
      {#if view.battery}
        <HubToggle
          sub
          text="On battery too"
          small="Drains it fast, and the laptop gets hot."
          on={status.batteryOverride}
            onChange={(on) => void analysis.save({ batteryOverride: on })}
        />
      {/if}
    </ul>
  {/if}
  {#if failed > 0}
    <div class="failures">
      <div class="count">{n(failed)} {failed === 1 ? 'file' : 'files'} couldn’t be analyzed</div>
      {#each analysis.failures as g (g.reason)}
        <details>
          <summary><span class="title">{FAILURE_TEXT[g.reason].title}</span><span class="many">{n(g.count)}</span></summary>
          <div class="why">
            <p>{FAILURE_TEXT[g.reason].why}</p>
            {#if RETRYABLE.includes(g.reason)}
              <button class="link" aria-disabled={analysis.retrying !== null} onclick={() => void analysis.retry(g.reason)}>{analysis.retrying === g.reason ? 'Trying again…' : 'Try again'}</button>
            {/if}
            <ul class="tracks">
              {#each g.tracks as t, i (i)}
                <li title="{t.path}{SAYS_MORE.includes(g.reason) ? `\n${t.error}` : ''}">{t.artist ? `${t.artist} – ` : ''}{t.title}</li>
              {/each}
            </ul>
          </div>
        </details>
      {/each}
    </div>
  {/if}
{/if}

<style>
  ul { margin: 0; padding: 0; }
  p { color: var(--text-muted); font-size: 12.5px; line-height: 1.45; margin: 8px 0 10px; }
  .now { margin: 8px 0 10px; font-size: 13.5px; }
  .now small { display: block; color: var(--text-subtle); font-size: 12px; margin-top: 2px; }
  .bar { height: 4px; background: var(--bg-input); border-radius: 2px; overflow: hidden; margin: 8px 0 6px; }
  .bar i { display: block; height: 100%; background: var(--tone); }
  .failures { border-top: 1px solid var(--border); padding-top: 10px; font-size: 13.5px; }
  .count { color: var(--warn); margin-bottom: 4px; }
  summary { display: flex; align-items: center; gap: 6px; padding: 4px 0; cursor: pointer; list-style: none; }
  summary::before { content: '›'; width: 10px; color: var(--text-subtle); transition: transform 0.15s; }
  details[open] > summary::before { transform: rotate(90deg); }
  summary:focus-visible, .link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  .title { flex: 1; min-width: 0; }
  .many { color: var(--text-subtle); font-size: 12px; font-variant-numeric: tabular-nums; }
  .why { padding: 0 0 6px 16px; }
  .why p { font-size: 12px; margin: 0 0 4px; }
  .link { border: 0; background: none; padding: 0; color: var(--accent-strong); cursor: pointer; font: inherit; font-size: 12px; }
  .link:hover:not([aria-disabled="true"]) { text-decoration: underline; }
  .link[aria-disabled="true"] { opacity: 0.6; cursor: default; }
  .tracks { list-style: none; margin-top: 4px; max-height: 180px; overflow-y: auto; font-size: 12px; color: var(--text-muted); }
  .tracks li { line-height: 1.6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
