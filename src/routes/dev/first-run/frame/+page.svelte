<script lang="ts">
  /** One state of the first run, in the gallery's frames (BOO-205). Dev only: the literal folds, so builds drop the import. */
  const frame = import.meta.env.DEV ? import('$lib/dev/FirstRunFrame.svelte') : null;
</script>

{#if frame}{#await frame then m}<m.default />{/await}{/if}
