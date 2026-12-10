<script lang="ts">
  /**
   * Debounced search input. Caller controls the value via two-way binding;
   * `onChange` fires after `delayMs` of input idleness; `onSubmitAlt` on ⌘↩
   * (Ctrl+↩ off the Mac), which Browse uses to search Discogs.
   */
  let {
    value = $bindable(''),
    placeholder = 'Search…',
    delayMs = 250,
    onChange,
    onSubmitAlt,
  }: {
    value?: string;
    placeholder?: string;
    delayMs?: number;
    onChange?: (v: string) => void;
    onSubmitAlt?: () => void;
  } = $props();

  let input: HTMLInputElement | undefined = $state();
  let timer: ReturnType<typeof setTimeout> | null = null;

  function onInput(e: Event) {
    const v = (e.target as HTMLInputElement).value;
    value = v;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => onChange?.(v), delayMs);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onSubmitAlt) {
      e.preventDefault();
      onSubmitAlt();
    }
  }

  export function focus() {
    input?.focus();
  }

  export function blur() {
    input?.blur();
  }

  export function clear() {
    value = '';
    onChange?.('');
  }
</script>

<input
  bind:this={input}
  class="search"
  type="text"
  {placeholder}
  {value}
  oninput={onInput}
  onkeydown={onKeydown}
/>

<style>
  .search {
    width: 100%;
    background: var(--bg-input);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    padding: 5px 9px;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    outline: none;
  }
  .search:focus { border-color: var(--accent-border); }
  .search::placeholder { color: var(--text-subtle); }
</style>
