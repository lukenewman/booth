<script lang="ts">
  /**
   * Connecting Discogs: how to make a personal access token, then a field to
   * paste it. The server checks the token with Discogs and saves it to the
   * settings file, so Booth carries on without a restart. Opens from the
   * library hub's Discogs row and from Add when no token is saved.
   */
  import ConnectPicture from './ConnectPicture.svelte';

  let {
    reason,
    onConnected,
  }: {
    reason?: 'no_token' | 'invalid_token';
    onConnected: (username: string) => void;
  } = $props();

  const DEVELOPERS_URL = 'https://www.discogs.com/settings/developers';

  type Phase = { kind: 'idle' } | { kind: 'checking' } | { kind: 'error'; message: string } | { kind: 'connected'; username: string };

  let token = $state('');
  let phase = $state<Phase>({ kind: 'idle' });
  let openedDiscogs = $state(false);
  let input: HTMLInputElement | undefined = $state();
  const connected = $derived(phase.kind === 'connected');

  const ERRORS: Record<string, string> = {
    malformed: 'That doesn’t look like a Discogs token. It’s a long run of letters and numbers, with no spaces.',
    rejected: 'Discogs didn’t accept that token. Generate a new one and paste it here.',
    unreachable: 'Couldn’t reach Discogs. Check your internet connection and try again.',
  };

  async function connect() {
    const value = token.trim();
    if (!value || phase.kind === 'checking' || connected) return;
    phase = { kind: 'checking' };
    try {
      const res = await fetch('/api/setup/discogs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        phase = { kind: 'error', message: ERRORS[data?.error] ?? ERRORS.unreachable };
        input?.focus();
        input?.select();
        return;
      }
      phase = { kind: 'connected', username: data.username };
      // Pull the collection in while the person reads the confirmation.
      void fetch('/api/sources/discogs/sync', { method: 'POST' }).catch(() => {});
      onConnected(data.username);
    } catch {
      phase = { kind: 'error', message: ERRORS.unreachable };
    }
  }

  function onPaste() {
    // Pasting is the whole of step three; don't make them click as well.
    queueMicrotask(() => void connect());
  }

  function onInput() {
    if (phase.kind === 'error') phase = { kind: 'idle' };
  }
</script>

<section class="discogs-connect">
  <h2 class="title">Connect your Discogs collection</h2>
  <p class="lede">
    Booth lets you browse and edit your Discogs collection alongside your local files. Connecting requires
    creating a personal access token from your Discogs account.
  </p>

  {#if reason === 'invalid_token' && !connected}
    <p class="notice" role="status">
      The key Booth had saved no longer works. Discogs may have revoked it, or it was generated again.
      Make a new one below.
    </p>
  {/if}

  <ol>
    <li class:done={openedDiscogs || connected}>
      <span class="marker">{openedDiscogs || connected ? '✓' : '1'}</span>
      <div class="body">
        <h3>Open your Discogs developer settings</h3>
        <p>The button opens the right page in your web browser. Sign in to Discogs if it asks.</p>
        <a class="button secondary" href={DEVELOPERS_URL} target="_blank" rel="noreferrer" onclick={() => (openedDiscogs = true)}>Open Discogs settings ↗</a>
      </div>
    </li>

    <li class:done={connected}>
      <span class="marker">{connected ? '✓' : '2'}</span>
      <div class="body">
        <h3>Generate a token and copy it</h3>
        <p>Under <em>Personal access token</em>, click <em>Generate new token</em>, then copy the long code it shows.</p>
        <ConnectPicture of="discogs-token" />
      </div>
    </li>

    <li class:done={connected} class:current={!connected}>
      <span class="marker">{connected ? '✓' : '3'}</span>
      <div class="body">
        <h3>Paste it here</h3>
        {#if phase.kind === 'connected'}
          <p class="success" role="status">Connected as <strong>{phase.username}</strong>. Your collection is syncing now.</p>
        {:else}
          <form onsubmit={(e) => { e.preventDefault(); void connect(); }}>
            <label class="visually-hidden" for="discogs-token">Discogs personal access token</label>
            <input
              id="discogs-token"
              bind:this={input}
              bind:value={token}
              onpaste={onPaste}
              oninput={onInput}
              type="password"
              autocomplete="off"
              spellcheck="false"
              placeholder="Paste your token"
              aria-invalid={phase.kind === 'error'}
              aria-describedby={phase.kind === 'error' ? 'token-error' : undefined}
              disabled={phase.kind === 'checking'}
            />
            <button class="button primary" type="submit" disabled={!token.trim() || phase.kind === 'checking'}>
              {phase.kind === 'checking' ? 'Checking…' : 'Connect'}
            </button>
          </form>
          {#if phase.kind === 'error'}
            <p class="error-callout" id="token-error" role="alert">{phase.message}</p>
          {:else}
            <p class="hint">Your personal access token is saved on this computer, and Booth only uses it to authenticate with Discogs.</p>
          {/if}
        {/if}
      </div>
    </li>
  </ol>
</section>

<style>
  .title { font-size: 16px; font-weight: 600; margin: 0 0 6px; }
  .lede { color: var(--text-muted); line-height: 1.55; margin: 0 0 18px; max-width: 60ch; }
  .notice {
    background: var(--warn-bg);
    border: 1px solid var(--warn-border);
    border-radius: var(--radius);
    padding: 10px 12px;
    margin: 0 0 18px;
    line-height: 1.5;
  }
  ol { list-style: none; margin: 0; padding: 0; }
  li { display: grid; grid-template-columns: 28px 1fr; gap: 14px; position: relative; padding-bottom: 20px; }
  li:not(:last-child)::before {
    content: '';
    position: absolute;
    left: 13.5px;
    top: 30px;
    bottom: 4px;
    width: 1px;
    background: var(--border);
  }
  .marker {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 13px;
    font-weight: 600;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    color: var(--text-muted);
  }
  li.current .marker { background: var(--accent-bg); border-color: var(--accent-border); color: var(--accent-strong); }
  li.done .marker { background: var(--accent); border-color: var(--accent); color: var(--bg-sunken); }
  h3 { font-size: 14px; font-weight: 600; margin: 4px 0 4px; }
  .body p { margin: 0 0 10px; line-height: 1.5; color: var(--text-muted); }
  .body em { font-style: normal; color: var(--text); }
  .button {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 0 14px;
    border-radius: var(--radius);
    font-weight: 500;
    text-decoration: none;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.secondary:hover { border-color: var(--text-subtle); }
  .button.primary { background: var(--accent); color: var(--bg-sunken); }
  .button.primary:hover:not(:disabled) { background: var(--accent-strong); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  form { display: flex; gap: 8px; margin-bottom: 8px; }
  input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    background: var(--bg-input);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    font-family: var(--font-mono);
    font-size: 13px;
  }
  input[aria-invalid='true'] { border-color: var(--danger); }
  .body .hint { font-size: 12px; color: var(--text-subtle); }
  .body .error-callout { color: var(--text); }
  .body .success { color: var(--text); }
  .success strong { color: var(--accent-strong); font-weight: 600; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
