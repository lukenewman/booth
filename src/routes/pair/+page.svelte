<script lang="ts">
  // Cloud-only (the desktop's /pair 404s in +page.ts). The flag is spelled out here rather than
  // read from $lib/cloudMode: only a literal the build folds keeps the import out of the desktop
  // bundle, pairing and passkey code with it.
  const pair = import.meta.env.VITE_BOOTH_CLOUD === '1' ? import('$lib/components/cloud/Pair.svelte') : null;
</script>

{#await pair then m}
  {#if m}<m.default />{/if}
{/await}
