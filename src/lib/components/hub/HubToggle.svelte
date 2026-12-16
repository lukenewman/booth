<script lang="ts">
  /**
   * An on/off option (BOO-234): the sentence and its small second line on the left, and a switch on the right. The whole row toggles it.
   * Never the browser's own `disabled`, which would drop the keyboard's place.
   */
  let {
    text,
    small = null,
    on,
    disabled = false,
    sub = false,
    onChange,
  }: {
    text: string;
    small?: string | null;
    on: boolean;
    disabled?: boolean;
    /** Belongs to the option above it: set in a little. */
    sub?: boolean;
    onChange: (on: boolean) => void;
  } = $props();
</script>

<li class="toggle" class:sub>
  <button role="switch" aria-checked={on} aria-disabled={disabled} onclick={() => { if (!disabled) onChange(!on); }}>
    <span class="t">
      <span class="sentence">{text}</span>
      {#if small}<small>{small}</small>{/if}
    </span>
    <span class="switch" class:on aria-hidden="true"><i></i></span>
  </button>
</li>

<style>
  .toggle { list-style: none; border-top: 1px solid var(--border); }
  button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 10px 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    font-size: 13.5px;
    text-align: left;
    cursor: pointer;
  }
  .sub button { padding-left: 16px; }
  button[aria-disabled="true"] { cursor: default; }
  button[aria-disabled="true"] .sentence { color: var(--text-muted); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  .t { flex: 1; min-width: 0; }
  .t small { display: block; color: var(--text-subtle); font-size: 12px; margin-top: 1px; }
  .switch {
    position: relative;
    flex-shrink: 0;
    width: 30px;
    height: 18px;
    border-radius: 999px;
    background: var(--bg-input);
    border: 1px solid var(--border);
    box-sizing: border-box;
    transition: background 0.15s, border-color 0.15s;
  }
  .switch i {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--text-muted);
    transition: transform 0.15s, background 0.15s;
  }
  .switch.on { background: var(--tone, var(--accent)); border-color: var(--tone, var(--accent)); }
  .switch.on i { transform: translateX(12px); background: #fff; }
  button:hover:not([aria-disabled="true"]) .switch:not(.on) { border-color: var(--text-subtle); }
  button[aria-disabled="true"] .switch { opacity: 0.55; }
</style>
