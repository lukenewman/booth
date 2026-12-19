<script lang="ts">
  /**
   * Whether this copy sends its usage numbers (BOO-243), and a way to read
   * them. Under the cards in Settings: it isn't about the library itself.
   */
  import { onMount } from 'svelte';
  import { usage } from '$lib/stores/usage.svelte';
  import { toast } from '$lib/stores/toast.svelte';
  import HubToggle from '../hub/HubToggle.svelte';
  import UsageReportModal from './UsageReportModal.svelte';

  let reading = $state(false);
  /** Where the switch was put, until that's saved or refused. */
  let wanted = $state<boolean | null>(null);
  const on = $derived(wanted ?? usage.view?.choice === 'yes');

  onMount(() => void usage.load());

  async function change(to: boolean) {
    if (wanted !== null) return;
    wanted = to;
    const saved = await usage.answer(to);
    wanted = null;
    if (!saved) toast.show('Booth didn’t answer. Try again.', { kind: 'error' });
  }
</script>

{#if usage.view}
  <div class="usage">
    <ul><HubToggle text="Send anonymous usage numbers" {on} onChange={(to) => void change(to)} /></ul>
    <button class="see" onclick={() => (reading = true)}>See what’s sent</button>
  </div>
{/if}
{#if reading}<UsageReportModal onClose={() => (reading = false)} />{/if}

<style>
  .usage { display: flex; align-items: center; gap: 18px; max-width: 1080px; margin-top: 20px; border-top: 1px solid var(--border); }
  ul { flex: 1; min-width: 0; margin: 0; padding: 0; }
  ul :global(.toggle) { border-top: 0; }
  .see { flex: none; padding: 0; border: 0; background: none; color: var(--text-muted); font: inherit; font-size: 12.5px; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
  .see:hover { color: var(--text); }
  .see:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
