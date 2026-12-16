<script lang="ts">
  /** The first run's gallery (BOO-205). Dev only: the literal folds, so builds drop the import. */
  const gallery = import.meta.env.DEV ? import('$lib/dev/FirstRunGallery.svelte') : null;
</script>

{#if gallery}{#await gallery then m}<m.default />{/await}{/if}
