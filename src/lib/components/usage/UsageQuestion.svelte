<script lang="ts">
  /**
   * Asks, once, whether to send anonymous usage numbers (BOO-243). At the end
   * of the first run it stays as a quiet line once answered; in Browse, for
   * people already past the first run, it's a strip whose × is a no. Neither
   * answer is favoured: the buttons look the same.
   */
  import { tick } from 'svelte';
  import { usage } from '$lib/stores/usage.svelte';
  import UsageReportModal from './UsageReportModal.svelte';

  let { place }: { place: 'first-run' | 'browse' } = $props();

  let reading = $state(false);
  let busy = false;
  let thanks: HTMLElement | undefined = $state();

  async function answer(yes: boolean) {
    if (busy) return;
    busy = true;
    const saved = await usage.answer(yes);
    busy = false;
    if (!saved) return;
    await tick();
    thanks?.focus({ preventScroll: true }); // the button pressed is gone, and focus with it
  }

  /** The app-wide shortcuts would take Enter, Space and Tab from the buttons. */
  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') e.stopPropagation();
  }
</script>

{#if usage.answered}
  {#if place === 'first-run'}
    <p class="thanks" bind:this={thanks} tabindex="-1">{usage.view?.choice === 'yes' ? 'Thanks. You can change this in Settings.' : 'Okay. Nothing will be sent.'}</p>
  {/if}
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <aside class={place} aria-label="Usage numbers" onkeydown={onKeydown}>
    <div class="says">
      <p>Help shape booth: send an anonymous summary of your library’s numbers once a week. No names, titles or file paths, ever. <button class="see" onclick={() => (reading = true)}>See exactly what’s sent</button></p>
      {#if usage.failed}<p class="failed" role="alert">Booth didn’t answer. Try again.</p>{/if}
    </div>
    <div class="answers">
      <button class="answer" onclick={() => void answer(true)}>Yes</button>
      <button class="answer" onclick={() => void answer(false)}>No thanks</button>
      {#if place === 'browse'}<button class="dismiss" aria-label="Dismiss" onclick={() => void answer(false)}>×</button>{/if}
    </div>
  </aside>
{/if}
{#if reading}<UsageReportModal onClose={() => (reading = false)} />{/if}

<style>
  aside { display: flex; align-items: center; gap: 14px; font-size: 13px; }
  .browse { flex: none; padding: 8px 14px; background: var(--accent-bg); border-bottom: 1px solid var(--accent-border); }
  .first-run { margin-top: 26px; padding: 14px 16px; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 10px; }
  .says { flex: 1; min-width: 0; }
  p { margin: 0; line-height: 1.45; }
  .failed { margin-top: 4px; color: var(--danger); }
  .thanks { margin-top: 26px; color: var(--text-muted); font-size: 13px; text-align: center; outline: none; }
  .answers { flex: none; display: flex; align-items: center; gap: 8px; }
  button { font: inherit; color: var(--text); background: none; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .see { padding: 0; border: 0; font-weight: 600; text-decoration: underline; text-underline-offset: 2px; }
  .answer { height: 24px; padding: 0 10px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); font-size: 12px; white-space: nowrap; }
  .first-run .answer { height: 28px; padding: 0 14px; border-radius: var(--radius); background: var(--bg-input); font-weight: 500; }
  .browse .answer { border-color: var(--accent-border); }
  .answer:hover { border-color: var(--accent); }
  .dismiss { width: 24px; height: 24px; padding: 0; border: 0; border-radius: var(--radius-sm); color: var(--text-muted); font-size: 18px; line-height: 1; }
  .dismiss:hover { color: var(--text); }
</style>
