<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';

  /** Claims the pairing code in the link the Mac showed, then lets the app load. */
  let phase = $state<'claiming' | 'paired' | 'expired'>('claiming');

  /** A readable name for the Mac's device list, guessed from the user agent. */
  function deviceName(ua: string): string {
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
    if (/Macintosh/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows PC';
    return 'Phone';
  }

  onMount(async () => {
    const code = decodeURIComponent(location.hash.slice(1)).trim();
    if (!code) { phase = 'expired'; return; }
    try {
      const res = await fetch('/api/cloud/v1/pair/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, deviceName: deviceName(navigator.userAgent) }),
      });
      phase = res.ok ? 'paired' : 'expired';
    } catch {
      phase = 'expired';
    }
  });

  // Replaces /pair#<code> with /, so the spent code leaves the address bar and history.
  const enter = () => goto('/', { replaceState: true });
</script>

{#if phase === 'expired'}
  <main class="cloud-screen"><p>That code has expired. Make a new one on your Mac.</p></main>
{:else if phase === 'paired'}
  <main class="cloud-screen">
    <h1>Booth</h1>
    <p>This phone is connected to your library.</p>
    <!-- Task 4 makes this "Save a passkey for next time"; for now it just goes on. -->
    <button class="primary" onclick={enter}>Continue</button>
  </main>
{:else}
  <main class="cloud-screen"><p class="dim">Connecting…</p></main>
{/if}

<style>
  .cloud-screen {
    min-height: 100dvh;
    display: flex; flex-direction: column; justify-content: center;
    gap: 12px; padding: 24px; padding-top: max(24px, env(safe-area-inset-top));
    max-width: 420px; margin: 0 auto;
  }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; }
  p { margin: 0; font-size: 15px; line-height: 1.45; }
  .dim { color: var(--text-muted); }
  .primary {
    margin-top: 8px; min-height: 44px; border-radius: 8px;
    background: var(--accent-bg); border: 1px solid var(--accent-border);
    color: var(--text); font-size: 15px; cursor: pointer;
  }
</style>
