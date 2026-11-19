<script lang="ts">
  import { cloudSession } from '$lib/cloud/session.svelte';
  import { signInWithPasskey } from '$lib/cloud/passkeys';

  let busy = $state(false);
  let failed = $state(false);

  /** On success the status check clears `signedOut` and the page's gate loads the app. */
  async function signIn() {
    busy = true;
    failed = false;
    try {
      failed = !(await signInWithPasskey()) || (await cloudSession.refresh()) !== 'ok';
    } finally {
      busy = false;
    }
  }
</script>

<main class="cloud-screen">
  <h1>Booth</h1>
  <p>This phone isn’t signed in to Booth Cloud.</p>
  <button class="primary" onclick={signIn} disabled={busy}>{busy ? 'Signing in…' : 'Sign in with your passkey'}</button>
  {#if failed}
    <p class="note" role="alert">That didn’t work. Try again, or pair this phone from Booth on your Mac.</p>
  {/if}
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
  .note { color: var(--text); }
  .primary {
    margin-top: 8px; min-height: 44px; border-radius: 8px;
    background: var(--accent-bg); border: 1px solid var(--accent-border);
    color: var(--text); font-size: 15px; cursor: pointer;
  }
  .primary:disabled { opacity: 0.6; cursor: default; }
</style>
