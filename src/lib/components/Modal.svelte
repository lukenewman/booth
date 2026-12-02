<script lang="ts">
  /**
   * One modal for the app: a native dialog opened with showModal(), closed by
   * Esc, the backdrop or the × button, giving focus back to whatever opened it.
   * Keys typed inside don't reach the app's shortcuts. Optional tabs above the body.
   */
  import { onMount, type Snippet } from 'svelte';

  let {
    title,
    onClose,
    children,
    tabs,
    tab = $bindable(),
  }: {
    title: string;
    onClose: () => void;
    children: Snippet;
    tabs?: { id: string; label: string }[];
    tab?: string;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();

  onMount(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      opener?.focus?.();
    };
  });

  function onCancel(e: Event) {
    // Esc: let the owner unmount us, so the closing path is always the same.
    e.preventDefault();
    onClose();
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={dialog}
  class="modal"
  aria-labelledby="modal-title"
  oncancel={onCancel}
  onkeydown={(e) => e.stopPropagation()}
  onclick={(e) => { if (e.target === dialog) onClose(); }}
>
  <div class="frame">
    <header>
      <h2 id="modal-title">{title}</h2>
      <button class="close" aria-label="Close" onclick={onClose}>×</button>
    </header>
    {#if tabs?.length}
      <div class="tabs" role="tablist">
        {#each tabs as t (t.id)}
          <button role="tab" aria-selected={tab === t.id} class:active={tab === t.id} onclick={() => (tab = t.id)}>{t.label}</button>
        {/each}
      </div>
    {/if}
    <div class="body">{@render children()}</div>
  </div>
</dialog>

<style>
  .modal {
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    background: var(--bg);
    color: var(--text);
    width: min(640px, calc(100vw - 32px));
    max-height: min(780px, calc(100vh - 64px));
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  }
  .modal::backdrop { background: rgba(0, 0, 0, 0.5); }
  .frame { display: flex; flex-direction: column; max-height: inherit; }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 18px 10px;
  }
  h2 { font-size: 15px; font-weight: 600; margin: 0; flex: 1; }
  .close {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 0;
    background: transparent;
    color: var(--text-muted);
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
  }
  .close:hover { background: var(--bg-raised); color: var(--text); }
  .tabs { display: flex; gap: 4px; padding: 0 18px; border-bottom: 1px solid var(--border); }
  .tabs button {
    border: 0;
    background: transparent;
    color: var(--text-muted);
    padding: 8px 10px;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
  }
  .tabs button.active { color: var(--text); border-bottom-color: var(--accent); }
  .body { padding: 12px 18px 20px; overflow-y: auto; font-size: 12px; }
</style>
