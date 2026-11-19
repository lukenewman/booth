<script lang="ts">
  let { onRetry }: { onRetry: () => Promise<void> } = $props();
  let trying = $state(false);
  async function retry() {
    trying = true;
    try { await onRetry(); } finally { trying = false; }
  }
</script>

<main class="cloud-screen">
  <h1>Booth</h1>
  <p>Can’t reach Booth Cloud. Check your connection and try again.</p>
  <button class="primary" onclick={retry} disabled={trying}>{trying ? 'Trying…' : 'Try again'}</button>
</main>

<style>
  .cloud-screen {
    min-height: 100dvh;
    display: flex; flex-direction: column; justify-content: center;
    gap: 12px; padding: 24px; padding-top: max(24px, env(safe-area-inset-top));
    max-width: 420px; margin: 0 auto;
  }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; }
  p { margin: 0; font-size: 15px; line-height: 1.45; color: var(--text-muted); }
  .primary {
    margin-top: 8px; min-height: 44px; border-radius: 8px;
    background: var(--accent-bg); border: 1px solid var(--accent-border);
    color: var(--text); font-size: 15px; cursor: pointer;
  }
  .primary:disabled { opacity: 0.6; cursor: default; }
</style>
