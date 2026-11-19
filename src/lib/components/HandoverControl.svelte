<script lang="ts">
  /**
   * Hand-over for a managed release: the Music app and rekordbox switch to
   * Booth's copies, and the originals move into the kept-originals folder.
   * After it, the rekordbox steps until rekordbox lists every copy.
   */
  let { unit }: { unit: string } = $props();

  interface State { handedOver: boolean; at: string | null; files: number; musicPending: number; rekordbox: 'none' | 'waiting' | 'done'; rekordboxWaiting: number; keptFolder: string; boothFolder: string }
  let s = $state<State | null>(null);
  let busy = $state(false);
  let confirming = $state<'over' | 'back' | null>(null);
  let problem = $state<string | null>(null);
  let note = $state<string | null>(null);

  async function load() {
    try { s = await fetch(`/api/handover/release/${encodeURIComponent(unit)}`).then((r) => r.json()); } catch { /* keep the last */ }
  }
  async function act(method: 'POST' | 'DELETE') {
    busy = true; problem = null; note = null;
    try {
      const res = await fetch(`/api/handover/release/${encodeURIComponent(unit)}`, { method });
      const body = await res.json();
      if (!res.ok) problem = body.error ?? 'Something went wrong.';

    } finally {
      busy = false; confirming = null;
      await load();
    }
  }
  $effect(() => { unit; void load(); });
</script>

{#if s}
  <div class="handover">
    {#if !s.handedOver && s.musicPending}
      <p class="problem">Your originals are back, but the Music app still plays Booth’s copies of {s.musicPending} track{s.musicPending === 1 ? '' : 's'}. Hand back again to point it at your originals.</p>
      <button disabled={busy} onclick={() => act('DELETE')}>{busy ? 'Handing back…' : 'Hand back'}</button>
    {:else if !s.handedOver}
      {#if confirming === 'over'}
        <p>The Music app will play Booth’s copies, keeping play counts, ratings and playlists. Your originals move to <code>{s.keptFolder}</code>, so other apps stop using them. Nothing is deleted, and you can hand back at any time.</p>
        <div class="row">
          <button disabled={busy} onclick={() => act('POST')}>{busy ? 'Handing over…' : 'Hand over'}</button>
          <button class="link" onclick={() => (confirming = null)}>cancel</button>
        </div>
      {:else}
        <button class="link" onclick={() => (confirming = 'over')}>hand over to Booth’s copies…</button>
      {/if}
    {:else}
      <div class="line"><span class="badge">Handed over</span>
        <span class="muted">The Music app plays Booth’s copies; your originals are in {s.keptFolder}.</span></div>
      {#if s.rekordbox === 'waiting'}
        <div class="guide">
          <strong>rekordbox still uses the originals of {s.rekordboxWaiting} track{s.rekordboxWaiting === 1 ? '' : 's'}.</strong>
          <ol>
            <li>In rekordbox, choose File → Display All Missing Files.</li>
            <li>Choose Auto Relocate and pick <code>{s.boothFolder}</code>.</li>
            <li>Export your collection again (File → Export Collection in xml format), so Booth can check.</li>
          </ol>
          <span class="muted">Cues, grids, play counts and playlists stay. Booth checked this on your library.</span>
        </div>
      {:else if s.rekordbox === 'done'}
        <div class="muted">rekordbox uses Booth’s copies too.</div>
      {/if}
      {#if confirming === 'back'}
        <p>Your originals go back where they were and the Music app plays them again. In rekordbox, run Auto Relocate again on the original folder.</p>
        <div class="row">
          <button disabled={busy} onclick={() => act('DELETE')}>{busy ? 'Handing back…' : 'Hand back'}</button>
          <button class="link" onclick={() => (confirming = null)}>cancel</button>
        </div>
      {:else}
        <button class="link" onclick={() => (confirming = 'back')}>hand back…</button>
      {/if}
    {/if}
    {#if problem}<p class="problem">{problem}</p>{/if}
    {#if note}<p class="muted">{note}</p>{/if}
  </div>
{/if}

<style>
  .handover { display: grid; gap: 6px; margin-top: 6px; font-size: 12px; }
  .line { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .row { display: flex; gap: 10px; align-items: center; }
  .badge { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--accent); }
  .muted { color: var(--text-subtle); }
  .guide { display: grid; gap: 4px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; }
  .guide ol { margin: 0; padding-left: 18px; }
  .problem { color: var(--danger); margin: 0; }
  p { margin: 0; color: var(--text-muted); }
  code { font-size: 11px; overflow-wrap: anywhere; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; justify-self: start; }
  button:not(.link) { font: inherit; font-size: 12px; cursor: pointer; border-radius: var(--radius); padding: 2px 8px; background: var(--bg-input); border: 1px solid var(--border-strong); color: var(--text); }
</style>
