<script lang="ts">
  import { toggleFormat, type FormatFilter } from '$lib/formatFilter';

  /** Browse's Vinyl / Digital filter: two toggles, both on by default; the last one on stays on. */
  let { value, onchange }: { value: FormatFilter; onchange: (f: FormatFilter) => void } = $props();

  function flip(which: 'vinyl' | 'digital') {
    const next = toggleFormat(value, which);
    if (next !== value) onchange(next);
  }
</script>

<div class="format" role="group" aria-label="Format">
  <button type="button" aria-pressed={value.vinyl} class:on={value.vinyl} onclick={() => flip('vinyl')}>Vinyl</button>
  <button type="button" aria-pressed={value.digital} class:on={value.digital} onclick={() => flip('digital')}>Digital</button>
</div>

<style>
  .format {
    display: flex;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    overflow: hidden;
    flex: none;
  }
  button {
    background: transparent;
    border: 0;
    color: var(--text-subtle);
    padding: 4px 9px;
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  button + button { border-left: 1px solid var(--border-strong); }
  button.on { background: var(--accent-bg); color: var(--text); }
</style>
