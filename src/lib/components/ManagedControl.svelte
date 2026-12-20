<script lang="ts">
  /**
   * The "Managed" badge of a release whose originals still exist, and the
   * popover behind it: "Use everywhere" (hand-over: the Music app switches to
   * Booth's copies, the originals move into the kept-originals folder), "Hand
   * back" to undo that, and "Unmanage" (Booth deletes its copies). What still
   * needs doing after one of these stays on the page, not in the popover.
   */
  import { untrack } from 'svelte';

  let { unit, owned, folder, lost, onUnmanaged }: {
    unit: string;
    /** How many copies Booth made, and where. */
    owned: number;
    folder: string;
    /** Renames that unmanaging would undo. */
    lost: string[];
    onUnmanaged: () => void;
  } = $props();

  interface State { handedOver: boolean; musicPending: number; rekordbox: 'none' | 'waiting' | 'done'; rekordboxWaiting: number; keptFolder: string; boothFolder: string }
  type Step = 'over' | 'back' | 'unmanage';
  let s = $state<State | null>(null);
  let open = $state(false);
  let step = $state<Step | null>(null);
  let busy = $state(false);
  let problem = $state<string | null>(null);
  let root: HTMLElement;
  let badge: HTMLButtonElement;
  let popover = $state<HTMLElement | null>(null);

  async function load(id: string) {
    const res = await fetch(`/api/handover/release/${encodeURIComponent(id)}`).catch(() => null);
    const body = res?.ok ? await res.json().catch(() => null) : null;
    if (body && id === unit) s = body;
  }
  $effect(() => {
    const id = unit;
    untrack(() => { s = null; open = false; step = null; problem = null; void load(id); });
  });

  function toggle() { open = !open; step = null; if (open) problem = null; }
  function closeToBadge() { open = false; step = null; badge?.focus(); }

  async function act(what: Step) {
    const id = unit;
    busy = true; problem = null;
    let error: string | null = null;
    try {
      const path = what === 'unmanage' ? `/api/takeover/release/${id}` : `/api/handover/release/${encodeURIComponent(id)}`;
      const res = await fetch(path, { method: what === 'over' ? 'POST' : 'DELETE' });
      if (!res.ok) error = (await res.json().catch(() => null))?.error ?? 'Something went wrong.';
    } catch {
      error = 'Something went wrong.';
    } finally {
      busy = false;
    }
    if (id !== unit) return;
    if (error) problem = error;
    else if (what === 'unmanage') { onUnmanaged(); return; }
    else if (open) closeToBadge();
    step = null;
    await load(id);
  }

  // Focus goes into the popover, and stays there when a step replaces the button that was pressed.
  $effect(() => { void step; popover?.focus({ preventScroll: true }); });

  // Capture, so Esc closes the popover and not the detail pane behind it.
  $effect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeToBadge();
    };
    const onPointer = (e: PointerEvent) => { if (!root.contains(e.target as Node)) open = false; };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  });
  function onFocusOut(e: FocusEvent) {
    if (open && e.relatedTarget && !root.contains(e.relatedTarget as Node)) open = false;
  }
</script>

{#snippet confirm(what: Step, label: string, doing: string)}
  <div class="row">
    <button disabled={busy} onclick={() => act(what)}>{busy ? doing : label}</button>
    <button class="link" disabled={busy} onclick={() => (step = null)}>Cancel</button>
  </div>
{/snippet}

<div class="managed" bind:this={root} onfocusout={onFocusOut}>
  <button class="badge" class:open bind:this={badge} aria-haspopup="dialog" aria-expanded={open}
    title={open ? null : `Booth manages these files, in ${folder}`} onclick={toggle}>Managed<span class="caret" aria-hidden="true">▾</span></button>
  {#if open}
    <div class="popover" role="dialog" aria-label="Managed by Booth" tabindex="-1" bind:this={popover}>
      {#if step === 'over'}
        <p>The Music app will play Booth’s copies, keeping play counts, ratings and playlists. Your originals move to <code>{s?.keptFolder}</code>. Nothing is deleted, and you can hand back at any time.</p>
        {#if s?.rekordbox === 'waiting'}
          <p class="warn">rekordbox will show {s.rekordboxWaiting === 1 ? 'this track' : `these ${s.rekordboxWaiting} tracks`} as missing until you run its Auto Relocate. Booth shows you the steps next.</p>
        {/if}
        {@render confirm('over', 'Use everywhere', 'Switching…')}
      {:else if step === 'back'}
        <p>Your originals go back where they were and the Music app plays them again.{#if s?.rekordbox !== 'none'}{' '}In rekordbox, run Auto Relocate again on the original folder.{/if}</p>
        {@render confirm('back', 'Hand back', 'Handing back…')}
      {:else if step === 'unmanage'}
        <p>Booth deletes its {owned} cop{owned === 1 ? 'y' : 'ies'} and plays your originals again. Stars, notes and playlists stay.{#if lost.length}{' '}Names you changed go back: {lost.join(', ')}.{/if}</p>
        {@render confirm('unmanage', 'Unmanage', 'Unmanaging…')}
      {:else if s?.handedOver}
        <p><strong>The Music app plays Booth’s copies too.</strong> Your originals are in <code>{s.keptFolder}</code>.{#if s.rekordbox === 'done'}{' '}rekordbox uses Booth’s copies as well.{/if}</p>
        <div class="row"><button onclick={() => (step = 'back')}>Hand back…</button></div>
      {:else if s?.musicPending}
        <p>The Music app still plays some of Booth’s copies. Hand back to finish pointing it at your originals.</p>
        <div class="row"><button disabled={busy} onclick={() => act('back')}>{busy ? 'Handing back…' : 'Hand back'}</button></div>
      {:else}
        <p><strong>Booth plays its own copies.</strong> Other apps still use your originals.</p>
        <div class="row">
          {#if s}<button onclick={() => (step = 'over')}>Use everywhere…</button>{/if}
          <button onclick={() => (step = 'unmanage')}>Unmanage…</button>
        </div>
      {/if}
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
    </div>
  {/if}
</div>

{#if problem && !open}<p class="problem below">{problem}</p>{/if}
{#if s && !s.handedOver && s.musicPending}
  <div class="below">
    <p class="problem">Your originals are back, but the Music app still plays Booth’s copies of {s.musicPending} track{s.musicPending === 1 ? '' : 's'}. Hand back again to point it at your originals.</p>
    <button disabled={busy} onclick={() => act('back')}>{busy ? 'Handing back…' : 'Hand back'}</button>
  </div>
{:else if s?.handedOver && s.rekordbox === 'waiting'}
  <div class="below guide">
    <strong>rekordbox still uses the originals of {s.rekordboxWaiting} track{s.rekordboxWaiting === 1 ? '' : 's'}.</strong>
    <ol>
      <li>In rekordbox, choose File → Display All Missing Files.</li>
      <li>Choose Auto Relocate and pick <code>{s.boothFolder}</code>.</li>
      <li>Export your collection again (File → Export Collection in xml format), so Booth can check.</li>
    </ol>
    <span class="muted">Cues, grids, play counts and playlists stay.</span>
  </div>
{/if}

<style>
  .managed { position: relative; flex-basis: 100%; }
  .badge { font: inherit; font-size: 10px; line-height: 1.5; color: var(--accent); background: none; border: 1px solid currentColor; border-radius: 3px; padding: 0 4px; cursor: pointer; }
  .badge:hover, .badge.open { background: var(--bg-raised); }
  .badge:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .caret { margin-left: 3px; }
  .popover {
    position: absolute; z-index: 20; top: calc(100% + 6px); left: 0; box-sizing: border-box; width: min(340px, 100%);
    display: grid; gap: 10px; padding: 12px 14px; line-height: 1.5;
    background: var(--bg); border: 1px solid var(--border-strong); border-radius: 8px; box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
  }
  .popover:focus { outline: none; }
  .below { flex-basis: 100%; display: grid; gap: 6px; justify-items: start; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .guide { gap: 4px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; }
  .guide ol { margin: 0; padding-left: 18px; }
  .muted { color: var(--text-subtle); }
  p { margin: 0; color: var(--text-muted); }
  strong { color: var(--text); font-weight: 500; }
  .warn { color: var(--warn); }
  .problem { color: var(--danger); }
  code { font-size: 11px; overflow-wrap: anywhere; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; text-decoration: underline; }
  button:not(.link, .badge) { font: inherit; font-size: 12px; cursor: pointer; border-radius: var(--radius); padding: 2px 8px; background: var(--bg-input); border: 1px solid var(--border-strong); color: var(--text); }
</style>
