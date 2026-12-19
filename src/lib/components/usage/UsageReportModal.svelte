<script lang="ts">
  /** The next usage report, character for character as it would be sent (BOO-243). Fetched afresh each time it opens. */
  import { onMount } from 'svelte';
  import { usage } from '$lib/stores/usage.svelte';
  import Modal from '../Modal.svelte';

  let { onClose }: { onClose: () => void } = $props();

  let phase = $state<'loading' | 'shown' | 'failed'>('loading');
  onMount(async () => { phase = (await usage.load()) && usage.view?.text ? 'shown' : 'failed'; });
</script>

<Modal title="What booth sends" {onClose}>
  {#if phase === 'shown' && usage.view}
    <p>This is the next report, exactly as it would go out.{#if !usage.view.sends}{' '}This copy of booth never sends it.{/if}</p>
    <!-- Focusable so the arrow keys can scroll it. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre tabindex="0" aria-label="The report">{usage.view.text}</pre>
  {:else}
    <p role="status">{phase === 'failed' ? 'Booth couldn’t put the report together. Close this and try again.' : 'Putting the report together…'}</p>
  {/if}
</Modal>

<style>
  p { margin: 0 0 12px; font-size: 13px; line-height: 1.45; color: var(--text-muted); }
  pre { margin: 0; padding: 12px 14px; max-height: 56vh; overflow: auto; background: var(--bg-sunken); border: 1px solid var(--border); border-radius: var(--radius); font-size: 12px; line-height: 1.5; user-select: text; -webkit-user-select: text; }
  pre:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
