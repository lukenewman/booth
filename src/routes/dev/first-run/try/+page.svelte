<script lang="ts">
  /** The pretend first run (BOO-205). Dev only: the literal folds, so builds drop the import. */
  const pretend = import.meta.env.DEV ? import('$lib/dev/FirstRunTry.svelte') : null;
</script>

{#if pretend}{#await pretend then m}<m.default />{/await}{/if}
