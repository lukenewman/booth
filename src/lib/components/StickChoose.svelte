<script lang="ts">
  /**
   * The choose screen (BOO-212): tracks changed on the player and in Booth since
   * the last sync. The sync waits, nothing saved yet, while you pick Booth's or the
   * player's version of each, whole. Both columns are on the stick's clock, so
   * they compare like for like.
   */
  import type { ChoiceRow, ChoiceVersion, StickCue } from '$lib/stores/sticks.svelte';

  let { stickId, rows, onOpen }: { stickId: string; rows: ChoiceRow[]; onOpen: (t: { trackId: string; label: string }) => void } = $props();

  type Pick = 'booth' | 'player';
  // Keyed by fileId, so the job poll replacing `rows` never resets a pick.
  let picks = $state<Record<string, Pick>>({});
  let sending = $state(false);
  let error = $state('');
  const complete = $derived(rows.every((r) => picks[r.fileId]));

  const pad = (num: number) => 'ABCDEFGH'[num] ?? `${num + 1}`;
  function time(ms: number): string {
    const t = Math.max(0, Math.round(ms));
    const m = Math.floor(t / 60000);
    const s = Math.floor((t % 60000) / 1000);
    return `${m}:${String(s).padStart(2, '0')}.${String(t % 1000).padStart(3, '0')}`;
  }
  const cueKey = (c: StickCue) => `${c.num}|${c.ms}|${c.endMs}|${c.name}`;
  const cueText = (c: StickCue) => `${c.num >= 0 ? `${pad(c.num)} ` : ''}${time(c.ms)}${c.endMs !== null ? `–${time(c.endMs)}` : ''}${c.name ? ` ${c.name}` : ''}`;
  const sorted = (v: ChoiceVersion) => [...v.cues].sort((a, b) => (a.num < 0 ? 99 : a.num) - (b.num < 0 ? 99 : b.num) || a.ms - b.ms);
  function gridText(v: ChoiceVersion): string {
    const g = v.grid;
    if (!g) return 'no grid';
    const base = `${(g.tempoCenti / 100).toFixed(2)} BPM, first beat ${time(g.firstBeatMs)}`;
    if (g.variable) return `${base}, variable tempo`;
    if (g.offsetMs < 0) return `${base}, grid ${-g.offsetMs} ms earlier`;
    if (g.offsetMs > 0) return `${base}, grid ${g.offsetMs} ms later`;
    return base;
  }
  const sameGrid = (a: ChoiceVersion, b: ChoiceVersion) => JSON.stringify(a.grid) === JSON.stringify(b.grid);

  // A row Booth can't build has no Booth's to pick: writing nothing would leave the stick without its cues.
  const all = (p: Pick) => (picks = { ...picks, ...Object.fromEntries(rows.filter((r) => p === 'player' || r.booth).map((r) => [r.fileId, p])) });

  async function go() {
    if (!complete || sending) return;
    sending = true;
    error = '';
    const r = await fetch(`/api/sticks/${stickId}/sync/choose`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ picks }) }).catch(() => null);
    if (!r?.ok) {
      error = 'Couldn’t send the choice. Try again.';
      sending = false;
    }
  }
  async function stop() {
    sending = true;
    await fetch(`/api/sticks/${stickId}/sync`, { method: 'DELETE' }).catch(() => null);
  }
</script>

{#snippet column(row: ChoiceRow, side: Pick, v: ChoiceVersion | null, other: ChoiceVersion | null)}
  <button type="button" role="radio" aria-checked={picks[row.fileId] === side} class="col" class:on={picks[row.fileId] === side} onclick={() => (picks[row.fileId] = side)} disabled={sending || !v}>
    <span class="col-head">{side === 'booth' ? 'Booth’s' : 'Player’s'}</span>
    {#if v}
      {@const others = new Set(other ? other.cues.map(cueKey) : [])}
      {#if v.cues.length}
        <span class="cues">
          {#each sorted(v) as c, i (i)}
            <span class="cue" class:diff={!!other && !others.has(cueKey(c))} class:memory={c.num < 0}>{cueText(c)}</span>
          {/each}
        </span>
      {:else}
        <span class="muted">no cues</span>
      {/if}
      <span class="grid" class:diff={!!other && !sameGrid(v, other)}>{gridText(v)}</span>
    {:else}
      <span class="muted">Booth can’t build its version right now</span>
    {/if}
  </button>
{/snippet}

<div class="choose-screen">
  <p>Changed on the player and in Booth since the last sync: {rows.length} {rows.length === 1 ? 'track' : 'tracks'}.</p>
  <div class="all">
    <button type="button" class="button secondary" onclick={() => all('booth')} disabled={sending}>All Booth’s</button>
    <button type="button" class="button secondary" onclick={() => all('player')} disabled={sending}>All player’s</button>
  </div>
  <ul class="rows">
    {#each rows as row (row.fileId)}
      <li class="row">
        <div class="row-head">
          <span class="label">{row.label}</span>
          {#if row.reason === 'unknown'}<span class="note">Booth can’t tell which side changed</span>{/if}
          <button type="button" class="button link" onclick={() => onOpen({ trackId: row.trackId, label: row.label })}>Open in deck</button>
        </div>
        <div class="cols" role="radiogroup" aria-label="Version of {row.label}">
          {@render column(row, 'booth', row.booth, row.player)}
          {@render column(row, 'player', row.player, row.booth)}
        </div>
      </li>
    {/each}
  </ul>
  {#if error}<p class="problem" role="alert">{error}</p>{/if}
  <div class="actions">
    <button type="button" class="button primary" onclick={go} disabled={!complete || sending}>Continue</button>
    <button type="button" class="button link" onclick={stop} disabled={sending}>Stop sync</button>
  </div>
</div>

<style>
  p { margin: 0 0 8px; line-height: 1.5; }
  .all { display: flex; gap: 8px; margin: 4px 0 10px; }
  .rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; max-height: 480px; overflow-y: auto; }
  .row-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 6px; }
  .label { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .note { font-size: 12px; color: var(--warning, #d29922); }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .col { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; text-align: left; padding: 8px 10px; background: var(--bg-input); border: 1px solid var(--border); border-radius: var(--radius); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
  .col:hover:not(:disabled) { border-color: var(--border-strong); }
  .col.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .col:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .col-head { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-subtle); }
  .col.on .col-head { color: var(--accent); }
  .cues { display: flex; flex-direction: column; gap: 1px; font-variant-numeric: tabular-nums; }
  .cue.memory { color: var(--text-muted); }
  .grid { color: var(--text-muted); font-variant-numeric: tabular-nums; }
  .diff { color: var(--text); font-weight: 600; }
  .diff::before { content: '• '; color: var(--accent); }
  .muted { color: var(--text-subtle); }
  .problem { color: var(--danger); }
  .actions { display: flex; gap: 12px; margin-top: 12px; align-items: center; }
  .button { display: inline-flex; align-items: center; height: 28px; padding: 0 14px; border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; cursor: pointer; font: inherit; }
  .button.primary { background: var(--accent); color: var(--bg); }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.link { background: none; padding: 0; color: var(--text-subtle); text-decoration: underline; height: auto; }
  .button:disabled { opacity: 0.45; cursor: default; }
  .button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
