<script lang="ts">
  /** The first run's opening question (BOO-251): where the music is, as three cards. */
  import type { SourceChoice } from '$lib/firstRun';
  import { onMount } from 'svelte';
  import Choices from './Choices.svelte';

  let { onPick, onRestore }: {
    onPick: (kind: SourceChoice) => void;
    /** Moving to a new Mac; left out, there's no link (a build without Booth Cloud). */
    onRestore?: () => void;
  } = $props();

  let heading: HTMLHeadingElement;
  onMount(() => heading.focus({ preventScroll: true })); // what was pressed to get here (Get started, Back) is gone, and focus with it
</script>

<div class="question">
  <h1 bind:this={heading} tabindex="-1">Connect your first source</h1>
  <p class="sub">Booth brings your sources together into one library. Pick one to start. You can add more later.</p>
  <Choices {onPick} />
  {#if onRestore}<button class="restore" onclick={onRestore}>Restore from Booth Cloud</button>{/if}
</div>

<style>
  .question { width: 100%; max-width: 780px; text-align: center; }
  h1 { font-size: 26px; font-weight: 600; margin: 0 0 8px; outline: none; }
  .sub { color: var(--text-muted); margin: 0 0 28px; }
  .restore:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .restore { margin-top: 24px; background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .restore:hover { color: var(--text); }
</style>
