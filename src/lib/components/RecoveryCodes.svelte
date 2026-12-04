<script lang="ts">
  /**
   * Eight recovery codes, shown once: grouped for reading, a copy button, the
   * line that says what they're for, and "I've saved them". Never stored or
   * logged; the parent drops them when `onDone` runs.
   */
  import { groupRecoveryCode } from '$lib/cloudPanel';

  let { codes, note, warning = null, onDone }: { codes: string[]; note: string; warning?: string | null; onDone: () => void } = $props();

  const grouped = $derived(codes.map((c) => groupRecoveryCode(c)));
  let copied = $state(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(grouped.join('\n'));
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch { /* the codes are selectable on screen */ }
  }
</script>

<div class="codes" data-testid="recovery-codes">
  <p>{note}</p>
  <ol>{#each grouped as c, i (i)}<li><code>{c}</code></li>{/each}</ol>
  {#if warning}<p class="warn">{warning}</p>{/if}
  <div class="row">
    <button class="button secondary" onclick={onDone}>I’ve saved them</button>
    <button class="link" onclick={copy}>{copied ? 'copied' : 'copy'}</button>
  </div>
</div>

<style>
  .codes { margin: 6px 0 12px; padding: 10px 12px; border: 1px solid var(--border-strong); border-radius: var(--radius); }
  .codes ol { margin: 0 0 10px; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 4px 16px; }
  code { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; color: var(--text); letter-spacing: 0.04em; user-select: all; }
  p { margin: 0 0 8px; line-height: 1.5; color: var(--text-muted); }
  .warn { color: var(--warn, #d69a2c); font-size: 12px; margin-top: 6px; }
  .row { display: flex; gap: 12px; align-items: center; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .button {
    display: inline-flex; align-items: center; height: 28px; padding: 0 12px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
</style>
