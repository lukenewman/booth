<script lang="ts">
  import { onMount } from 'svelte';
  import '../app.css';
  import Toast from '$lib/components/Toast.svelte';
  import DesktopTitlebar from '$lib/components/DesktopTitlebar.svelte';
  import { feedback } from '$lib/stores/feedback.svelte';
  let { children } = $props();

  // The server marks the page when it's running inside the desktop app.
  // Help → Send Feedback… in the Mac's menu bar (desktop/src/main.ts) reaches the page as this event.
  onMount(() => {
    const show = () => void feedback.show();
    window.addEventListener('booth:feedback', show);
    return () => window.removeEventListener('booth:feedback', show);
  });

  const desktop = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-desktop');
</script>

{#if desktop}<DesktopTitlebar />{/if}
{@render children()}
{#if feedback.open}{#await import('$lib/components/feedback/FeedbackModal.svelte') then m}<m.default />{/await}{/if}
<Toast />
