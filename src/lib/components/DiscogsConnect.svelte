<script lang="ts">
  /**
   * Connecting Discogs: one button, which opens Discogs's approval page in the
   * web browser, and the wait until it's approved. Used by the first run and
   * by Settings' Discogs window; the login itself lives in its store.
   */
  import { onMount } from 'svelte';
  import type { LoginProblem } from '$lib/server/sources/discogs/login';
  import { discogsLogin } from '$lib/stores/discogsLogin.svelte';

  let { again = false, onConnected }: {
    /** Discogs stopped accepting the login Booth has. */
    again?: boolean;
    /** Booth turned out to be connected while this was open. */
    onConnected?: (username: string) => void;
  } = $props();

  const PROBLEMS: Record<LoginProblem, string> = {
    refused: 'Discogs didn’t give Booth access. Log in again if you meant to approve it.',
    expired: 'That took too long, so Discogs closed the request. Log in again.',
    unreachable: 'Couldn’t reach Discogs. Check your internet connection and try again.',
    failed: 'Discogs didn’t accept the login. Try again.',
    not_configured: 'This copy of Booth can’t log in to Discogs. Download the latest version and try again.',
  };

  const status = $derived(discogsLogin.status);
  const problem = $derived(status.state in PROBLEMS ? PROBLEMS[status.state as LoginProblem] : null);

  onMount(() => void discogsLogin.resume());

  let was = '';
  $effect(() => {
    if (status.state === 'connected' && was && was !== 'connected') onConnected?.(status.username);
    was = status.state;
  });
</script>

<section class="discogs-connect">
  {#if again && status.state !== 'connected'}
    <h2 class="title">Log in to Discogs again</h2>
    <p class="lede">Discogs isn’t accepting the login Booth has saved. Your library is still here; log in again to keep it in step.</p>
  {:else}
    <h2 class="title">Connect your Discogs collection</h2>
    <p class="lede">Booth lets you browse and edit your Discogs collection alongside your local files.</p>
  {/if}

  {#if status.state === 'connected'}
    <p class="said" role="status">Connected as <strong>{status.username}</strong>. Your collection is syncing now.</p>
  {:else if status.state === 'waiting'}
    <p class="said" role="status"><b>Approve Booth on Discogs, then come back here.</b></p>
    <p class="links">
      <a href={status.authorizeUrl} target="_blank" rel="noreferrer">Open Discogs again</a>
      <button type="button" onclick={() => void discogsLogin.cancel()}>Cancel</button>
    </p>
  {:else}
    {#if problem}<p class="notice" role="alert">{problem}</p>{/if}
    <button type="button" class="login" disabled={discogsLogin.starting} onclick={() => void discogsLogin.start()}>Log in with Discogs</button>
    <p class="hint">Opens Discogs in your web browser, where you approve Booth.</p>
  {/if}
</section>

<style>
  .title { font-size: 16px; font-weight: 600; margin: 0 0 6px; }
  .lede { color: var(--text-muted); line-height: 1.55; margin: 0 0 18px; max-width: 60ch; }
  .notice {
    background: var(--warn-bg);
    border: 1px solid var(--warn-border);
    border-radius: var(--radius);
    padding: 10px 12px;
    margin: 0 0 14px;
    line-height: 1.5;
  }
  .login {
    height: 32px;
    padding: 0 14px;
    border: 1px solid transparent;
    border-radius: var(--radius);
    background: var(--accent);
    color: var(--bg-sunken);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }
  .login:hover:not(:disabled) { background: var(--accent-strong); }
  .login:disabled { opacity: 0.5; cursor: default; }
  .login:focus-visible, .links > :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .hint { font-size: 12px; color: var(--text-subtle); margin: 8px 0 0; }
  .said { margin: 0 0 10px; line-height: 1.5; color: var(--text); }
  .said b { font-weight: 500; }
  .said strong { color: var(--accent-strong); font-weight: 600; }
  .links { display: flex; gap: 16px; margin: 0; font-size: 13px; }
  .links a, .links button { border: 0; background: none; padding: 0; color: var(--accent-strong); cursor: pointer; font: inherit; text-decoration: none; }
  .links button { color: var(--text-muted); }
  .links > :hover { text-decoration: underline; }
</style>
