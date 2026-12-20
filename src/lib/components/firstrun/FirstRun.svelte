<script lang="ts">
  /**
   * A new DJ's first launch (BOO-251): one question at a time in the whole window, with no rail and
   * no status icons, until there's music to browse. The server works out the step, so quitting
   * partway resumes where it left off.
   */
  import { onMount } from 'svelte';
  import type { SourceChoice } from '$lib/firstRun';
  import { firstRun } from '$lib/stores/firstRun.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';
  import ComingIn from './ComingIn.svelte';
  import ConnectStep from './ConnectStep.svelte';
  import Intro from './Intro.svelte';
  import Question from './Question.svelte';

  // Booth Cloud only in builds that have it (BOO-238); the literal folds, so release builds don't carry the restore screens.
  const loadRestore = import.meta.env.VITE_BOOTH_CLOUD !== '1' && (import.meta.env.DEV || import.meta.env.VITE_BOOTH_CLOUD_FEATURE === '1') ? () => import('../RestoreFlow.svelte') : null;

  let { offerRestore = true }: {
    /** The gallery turns the restore link off, to show what a release build shows. */
    offerRestore?: boolean;
  } = $props();

  // iTunes is in once its import starts, which can be minutes after the click, with another screen open by then.
  // Its own step stays open for the playlists to be picked (BOO-333).
  const itunesIn = $derived(musicLibrary.phase.kind === 'importing' || musicLibrary.phase.kind === 'done');
  const picking = $derived(musicLibrary.pick.kind === 'choosing');
  $effect(() => {
    if (itunesIn) void (picking ? firstRun.load() : firstRun.connected('itunes'));
  });

  /** The restore screens, and whether this Mac already entered a recovery code (so they skip asking). */
  async function openRestore() {
    const status = fetch('/api/cloud/status').then((r) => r.json()).catch(() => null);
    const [flow, s] = await Promise.all([loadRestore!(), status]);
    return { Flow: flow.default, connected: !!s?.detached };
  }

  // Quit while iTunes was being read: it carries on, behind the screen that shows it.
  onMount(async () => {
    if (await musicLibrary.resume()) firstRun.behind = true;
  });

  const connected = (kind: SourceChoice) => void firstRun.connected(kind);
</script>

{#snippet restore()}
  {#if loadRestore}
    {#await openRestore() then r}<r.Flow connected={r.connected} />{:catch}<p class="problem">Couldn’t open this. Go back and try again.</p>{/await}
  {/if}
{/snippet}

<main class="first-run">
  {#if firstRun.screen}
    {#key firstRun.screen}
      <ConnectStep kind={firstRun.screen} onBack={() => firstRun.back()} onConnected={connected} {restore} />
    {/key}
  {:else if firstRun.view && firstRun.behind}
    <ComingIn view={firstRun.view} />
  {:else if firstRun.view?.step === 'question' && !firstRun.introSeen}
    <Intro onNext={() => (firstRun.introSeen = true)} />
  {:else if firstRun.view?.step === 'question'}
    <Question onPick={(kind) => (firstRun.screen = kind)} onRestore={loadRestore && offerRestore ? () => (firstRun.screen = 'restore') : undefined} />
  {:else if firstRun.view}
    <ComingIn view={firstRun.view} />
  {/if}
</main>

<style>
  .first-run {
    height: calc(100dvh - var(--titlebar-h));
    margin-top: var(--titlebar-h);
    padding: 32px 24px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    /* Centered while it fits, scrolling from the top when it doesn't. */
    justify-content: safe center;
  }
</style>
