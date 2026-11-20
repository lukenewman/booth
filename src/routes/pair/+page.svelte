<script lang="ts">
  // Cloud-only (the desktop's /pair 404s in +page.ts). The flag is spelled out here rather than
  // read from $lib/cloudMode: only a literal the build folds keeps the import out of the desktop
  // bundle, pairing and passkey code with it.
  const pair = import.meta.env.VITE_BOOTH_CLOUD === '1' ? import('$lib/components/cloud/Pair.svelte') : null;
</script>

{#await pair then m}
  {#if m}<m.default />{/if}
{:catch}
  <main class="cloud-screen"><p role="alert">Can’t reach Booth Cloud. Check your connection and reload this page.</p></main>
{/await}

<style>
  .cloud-screen { min-height: 100dvh; display: flex; align-items: center; padding: 24px; color: var(--text-muted); }
</style>
