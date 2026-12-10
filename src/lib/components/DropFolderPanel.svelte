<script lang="ts">
  /**
   * Add to Library's settings: where the drop folder is (show it, change it) and what the last drops
   * brought in (BOO-242). Reads the hub's summary, so it moves as the row does.
   */
  import { chooseFolder } from '$lib/pickFolder';
  import { hub } from '$lib/stores/hub.svelte';
  import { dayLabel, dropAddedLine } from '$lib/hub';

  const drop = $derived(hub.summary?.drop ?? null);

  let busy = $state(false);
  let problem = $state<string | null>(null);

  async function change() {
    busy = true;
    problem = null;
    try {
      const r = await chooseFolder('Choose where Booth looks for music to add', drop?.path ?? '~/Music');
      if (r.error) { problem = r.error; return; }
      if (!r.path) return;
      const res = await fetch('/api/drop-folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: r.path }) });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { problem = body.error ?? 'Couldn’t use that folder.'; return; }
      await hub.load();
    } catch {
      problem = 'Couldn’t reach Booth.';
    } finally {
      busy = false;
    }
  }
</script>

{#if drop}
  <section class="where">
    <div class="line"><span class="label">where it is</span></div>
    <div class="folder">
      <span class="path" title={drop.path}>{drop.path}</span>
      <button class="button secondary" onclick={() => void hub.reveal(drop.path)}>Show in Finder</button>
      <button class="button secondary" disabled={busy} onclick={change}>{busy ? 'Choosing…' : 'Change…'}</button>
    </div>
    {#if problem}<p class="problem">{problem}</p>{/if}
    <p>Booth takes audio files, and unpacks zips. Once every track from a zip is in, the zip and what's left of it go to the Trash.</p>
  </section>

  {#if drop.stuck.length}
    <section class="stuck">
      <div class="line"><span class="label">left in the folder</span></div>
      {#each drop.stuck as z, i (i)}
        <div class="run">
          <div class="item fail">{z.name} <span class="why">{z.problem}</span></div>
          {#each z.failed as f, j (j)}
            <div class="item muted">{f.name} <span class="why">{f.error}</span></div>
          {/each}
        </div>
      {/each}
      <p>Fix or replace the zip and Booth tries again; tracks that went in stay in.</p>
    </section>
  {/if}

  <section class="recent">
    <div class="line"><span class="label">recent</span></div>
    {#each drop.recent as run, i (i)}
      <div class="run">
        <div class="when">{dayLabel(run.at)}</div>
        {#each run.added as a, j (j)}
          <div class="item">{dropAddedLine(a)}</div>
        {/each}
        {#if run.alreadyHave.length}
          <div class="sub">Already in Booth</div>
          {#each run.alreadyHave as n, k (k)}<div class="item muted">{n}</div>{/each}
        {/if}
        {#each run.unzipped as z, u (u)}
          <div class="item muted">{z} unpacked and moved to the Trash</div>
        {/each}
        {#each run.cleared as c, v (v)}
          <div class="item muted">What was left in “{c}” moved to the Trash</div>
        {/each}
        {#each run.failed as f, m (m)}
          <div class="item fail">{f.name} <span class="why">{f.error}</span></div>
        {/each}
      </div>
    {:else}
      <p>Nothing yet. Anything you drop here is filed into Booth’s folder.</p>
    {/each}
  </section>
{:else}
  <p>Loading…</p>
{/if}

<style>
  .where, .stuck { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
  .line { line-height: 1.6; }
  .label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .folder { display: flex; gap: 8px; align-items: center; line-height: 1.6; }
  .path { color: var(--text); font-weight: 600; min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  p { margin: 8px 0 0; line-height: 1.5; color: var(--text-muted); }
  .problem { color: var(--danger); }
  .run { padding: 8px 0; border-bottom: 1px solid var(--border); }
  .run:last-child { border-bottom: 0; }
  .when { color: var(--text-subtle); font-size: 12px; margin-bottom: 2px; }
  .sub { color: var(--text-subtle); font-size: 12px; margin-top: 4px; }
  .item { line-height: 1.5; overflow-wrap: anywhere; }
  .item.muted { color: var(--text-muted); }
  .item.fail { color: var(--danger); }
  .why { color: var(--text-muted); }
  .button {
    display: inline-flex; align-items: center; height: 26px; padding: 0 10px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button:disabled { opacity: 0.5; cursor: default; }
</style>
