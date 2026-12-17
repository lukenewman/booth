<script lang="ts">
  /** One state of the first run for the gallery, or with `?try` the whole of it (BOO-205). Dev only: the literal folds, so builds drop the imports. */
  import { page } from '$app/state';
  const frame = !import.meta.env.DEV ? null : page.url.searchParams.has('try') ? import('$lib/dev/FirstRunTryFrame.svelte') : import('$lib/dev/FirstRunFrame.svelte');
</script>

{#if frame}{#await frame then m}<m.default />{/await}{/if}
