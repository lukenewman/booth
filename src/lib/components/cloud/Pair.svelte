<script lang="ts">
  import { onMount } from 'svelte';
  import { goto, replaceState } from '$app/navigation';

  /** Claims the pairing code in the link the Mac showed, then lets the app load. */
  type Phase = 'claiming' | 'paired' | 'expired' | 'too_many' | 'offline' | 'server';
  let phase = $state<Phase>('claiming');

  const MESSAGES: Record<Exclude<Phase, 'claiming' | 'paired'>, string> = {
    expired: 'That code has expired. Make a new one on your Mac.',
    too_many: 'Too many tries. Wait a minute and try again.',
    offline: 'Can’t reach Booth Cloud. Check your connection and try again.',
    server: 'Booth Cloud had a problem. Try again in a moment.',
  };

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
    let res: Response;
    try {
      res = await fetch('/api/cloud/v1/pair/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, deviceName: deviceName(navigator.userAgent) }),
      });
    } catch {
      phase = 'offline';
      return;
    }
    if (res.ok) {
      // The code is spent: take it out of the address bar and history now, so a
      // refresh opens the app rather than calling a used code expired.
      replaceState('/', {});
      phase = 'paired';
    } else if (res.status === 429) phase = 'too_many';
    else if (res.status >= 500) phase = 'server';
    else phase = 'expired';
  });

  const enter = () => goto('/', { replaceState: true });
</script>

{#if phase === 'paired'}
  <main class="cloud-screen">
    <h1>Booth</h1>
    <p>This phone is connected to your library.</p>
    <!-- Task 4 makes this "Save a passkey for next time"; for now it just goes on. -->
    <button class="primary" onclick={enter}>Continue</button>
  </main>
{:else if phase === 'claiming'}
  <main class="cloud-screen"><p class="dim">Connecting…</p></main>
{:else}
  <main class="cloud-screen"><p>{MESSAGES[phase]}</p></main>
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
