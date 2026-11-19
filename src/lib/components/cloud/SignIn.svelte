<script lang="ts">
  // Passkey sign-in arrives with Task 4; until then a phone gets in by pairing.
</script>

<main class="cloud-screen">
  <h1>Booth</h1>
  <p>This phone isn’t signed in to Booth Cloud.</p>
  <p class="how">On your Mac: Booth → Sources → Booth Cloud → Add a phone.</p>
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
  .how { color: var(--text); }
</style>
