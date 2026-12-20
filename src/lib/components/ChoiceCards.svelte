<script lang="ts" generics="T extends string">
  /** One question answered by picking a card: what comes in from iTunes, and from rekordbox. */
  let { legend, options, value, onChoose }: {
    legend: string;
    options: { value: T; name: string; says: string }[];
    value: T;
    onChoose: (value: T) => void;
  } = $props();

  const group = $props.id();
</script>

<fieldset>
  <legend>{legend}</legend>
  <div class="cards">
    {#each options as o (o.value)}
      <label>
        <input type="radio" name={group} value={o.value} checked={value === o.value} onchange={() => onChoose(o.value)} />
        <span class="name">{o.name}<span class="tick" aria-hidden="true">✓</span></span>
        <span>{o.says}</span>
      </label>
    {/each}
  </div>
</fieldset>

<style>
  fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
  legend { padding: 0; margin-bottom: 8px; color: var(--text); font-weight: 500; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
  label { position: relative; display: flex; flex-direction: column; gap: 3px; padding: 12px 14px; line-height: 1.45; font-size: 13px; color: var(--text-muted); background: var(--bg); border: 1px solid var(--border-strong); border-radius: 8px; cursor: pointer; }
  label:hover { border-color: var(--text-subtle); }
  label:has(:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg)); }
  label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* Still there for the keyboard and screen readers; the card shows the choice. */
  input { position: absolute; width: 1px; height: 1px; margin: 0; padding: 0; opacity: 0; }
  .name { display: flex; justify-content: space-between; gap: 8px; color: var(--text); font-weight: 500; }
  .tick { visibility: hidden; color: var(--accent-strong); }
  label:has(:checked) .tick { visibility: visible; }
</style>
