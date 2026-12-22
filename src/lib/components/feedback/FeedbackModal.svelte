<script lang="ts">
  /**
   * Send feedback (BOO-353): a message, and all of what will be sent, as it will be sent. The
   * box below shows `feedback.text`, which is also what Copy copies and Send posts.
   */
  import { tick } from 'svelte';
  import { MAX_CONTACT, MAX_MESSAGE } from '$lib/feedback';
  import { feedback } from '$lib/stores/feedback.svelte';
  import Modal from '../Modal.svelte';

  const sending = $derived(feedback.phase === 'sending');
  let copied = $state<'yes' | 'no' | null>(null);
  let done: HTMLElement | undefined = $state();
  let messageBox: HTMLTextAreaElement | undefined = $state();

  $effect(() => messageBox?.focus());

  function edited() {
    copied = null;
    feedback.edited();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(feedback.text);
      copied = 'yes';
    } catch {
      copied = 'no';
    }
  }

  async function send() {
    copied = null;
    await feedback.send();
    await tick();
    done?.focus({ preventScroll: true }); // the button pressed is gone, and focus with it
  }
</script>

<Modal title="Send feedback" onClose={() => feedback.close()}>
  {#if feedback.phase === 'loading'}
    <p role="status">Getting booth’s log…</p>
  {:else if feedback.phase === 'unreadable'}
    <p role="alert">Booth didn’t answer. <button class="link" onclick={() => void feedback.load()}>Try again</button></p>
  {:else if feedback.phase === 'sent'}
    <p class="done" bind:this={done} tabindex="-1">Your message arrived. Thank you.</p>
    <div class="actions"><button class="btn primary" onclick={() => feedback.close()}>Close</button></div>
  {:else}
    <label for="feedback-message">What happened?</label>
    <textarea id="feedback-message" bind:this={messageBox} bind:value={feedback.message} oninput={edited} maxlength={MAX_MESSAGE} rows="5" disabled={sending} placeholder="What you were doing, and what booth did"></textarea>

    <label for="feedback-contact">Where to reach you <span>(optional)</span></label>
    <input id="feedback-contact" type="text" bind:value={feedback.contact} oninput={edited} maxlength={MAX_CONTACT} disabled={sending} autocomplete="off" spellcheck="false" placeholder="An email address or a handle, if you’d like a reply" />

    <label class="tick"><input type="checkbox" bind:checked={feedback.attach} onchange={edited} disabled={sending} /> Send booth’s log and how it’s doing, which helps find the cause</label>

    <h3 id="feedback-text">Everything that will be sent</h3>
    <!-- Focusable so the arrow keys can scroll it. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre tabindex="0" aria-labelledby="feedback-text">{feedback.text}</pre>
    {#if feedback.attach}
      <p class="note">Song names, playlists and folders are taken out of the log. If you spot something you’d rather not send, untick the log.</p>
    {/if}

    {#if !feedback.sends}
      <p>This copy of booth can’t send messages itself. Copy it and pass it on.</p>
    {:else if feedback.problem === 'limit'}
      <p class="problem" role="alert">It didn’t send: too many messages have come in lately. Yours is still here. Try again later, or copy it.</p>
    {:else if feedback.problem}
      <p class="problem" role="alert">It didn’t send. Your message is still here. Try again, or copy it.</p>
    {/if}
    <div class="actions">
      <span role="status">{copied === 'yes' ? 'Copied' : copied === 'no' ? 'Couldn’t copy. Select the text instead.' : ''}</span>
      <button class="btn" onclick={() => void copy()}>Copy</button>
      {#if feedback.sends}<button class="btn primary" onclick={() => void send()} disabled={sending || !feedback.written}>{sending ? 'Sending…' : 'Send'}</button>{/if}
    </div>
  {/if}
</Modal>

<style>
  p { margin: 0 0 12px; font-size: 13px; line-height: 1.45; color: var(--text-muted); }
  label, h3 { display: block; margin: 0 0 6px; font-size: 13px; font-weight: 500; color: var(--text); }
  label span { color: var(--text-muted); font-weight: 400; }
  textarea, input[type='text'] {
    display: block; width: 100%; margin: 0 0 14px; padding: 8px 10px; background: var(--bg-input);
    border: 1px solid var(--border-strong); border-radius: var(--radius-sm); color: var(--text); font: inherit; font-size: 13px; line-height: 1.45;
  }
  textarea { resize: vertical; min-height: 72px; }
  textarea:focus-visible, input:focus-visible, pre:focus-visible, .btn:focus-visible, .link:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .tick { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; font-weight: 400; cursor: pointer; }
  .tick input { margin: 0; accent-color: var(--accent); }
  pre {
    margin: 0 0 8px; padding: 10px 12px; height: 200px; overflow: auto; background: var(--bg-sunken); border: 1px solid var(--border);
    border-radius: var(--radius); font-family: var(--font-mono); font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text;
  }
  .note { font-size: 12px; }
  .problem { color: var(--danger); }
  .done { outline: none; color: var(--text); }
  .actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
  .actions span { margin-right: 4px; color: var(--text-muted); font-size: 12px; }
  .btn { height: 28px; padding: 0 14px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); background: var(--bg-raised); color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
  .btn:hover:not(:disabled) { background: var(--bg-input); }
  .btn.primary { background: var(--accent-bg); border-color: var(--accent-border); }
  .btn.primary:hover:not(:disabled) { border-color: var(--accent); }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .link { padding: 0; border: 0; background: none; color: var(--text); font: inherit; text-decoration: underline; cursor: pointer; }
</style>
