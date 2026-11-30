<script lang="ts">
  /** The "date added" part of a smart playlist rule. */
  import { ADDED_UNITS, type AddedRule, type AddedUnit } from '$lib/smartRule';

  let { value, onchange }: { value: AddedRule | undefined; onchange: (v: AddedRule | undefined) => void } = $props();

  type Mode = 'any' | AddedRule['mode'];
  const mode = $derived<Mode>(value?.mode ?? 'any');

  function day(offsetDays = 0): string {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function setMode(m: Mode) {
    if (m === 'any') onchange(undefined);
    else if (m === 'last') onchange({ mode: 'last', n: 30, unit: 'day' });
    else if (m === 'between') onchange({ mode: 'between', from: day(-30), to: day() });
    else onchange({ mode: m, date: value && 'date' in value ? value.date : day() });
  }

  function setN(raw: string) {
    if (value?.mode !== 'last') return;
    const n = Math.max(1, Math.min(9999, Math.floor(Number(raw)) || 1));
    onchange({ ...value, n });
  }
</script>

<span class="added">
  <label>
    added
    <select value={mode} onchange={(e) => setMode(e.currentTarget.value as Mode)} aria-label="Date added">
      <option value="any">any time</option>
      <option value="last">in the last</option>
      <option value="after">after</option>
      <option value="before">before</option>
      <option value="between">between</option>
    </select>
  </label>
  {#if value?.mode === 'last'}
    <input class="n" type="number" min="1" max="9999" value={value.n}
      onchange={(e) => setN(e.currentTarget.value)} aria-label="How many" />
    <select value={value.unit} aria-label="Unit"
      onchange={(e) => value?.mode === 'last' && onchange({ ...value, unit: e.currentTarget.value as AddedUnit })}>
      {#each ADDED_UNITS as u (u)}<option value={u}>{value.n === 1 ? u : `${u}s`}</option>{/each}
    </select>
  {:else if value?.mode === 'before' || value?.mode === 'after'}
    <input type="date" value={value.date} aria-label="Date"
      onchange={(e) => { const v = value; if (e.currentTarget.value && v && 'date' in v) onchange({ ...v, date: e.currentTarget.value }); }} />
  {:else if value?.mode === 'between'}
    <input type="date" value={value.from} aria-label="From"
      onchange={(e) => value?.mode === 'between' && e.currentTarget.value && onchange({ ...value, from: e.currentTarget.value })} />
    <span>and</span>
    <input type="date" value={value.to} aria-label="To"
      onchange={(e) => value?.mode === 'between' && e.currentTarget.value && onchange({ ...value, to: e.currentTarget.value })} />
  {/if}
</span>

<style>
  .added { display: inline-flex; gap: 4px; align-items: center; color: var(--text-muted); }
  label { display: inline-flex; gap: 4px; align-items: center; }
  select, input {
    height: 22px;
    padding: 0 6px;
    background: var(--bg-input);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    font: inherit;
    color: var(--text);
    color-scheme: dark light;
  }
  .n { width: 56px; }
  select:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
