<script lang="ts">
  /**
   * Letting Booth manage releases, in Sources → Local: where Booth's folder
   * lives, the first sample, copying in progress, and the releases Booth
   * manages, each with a way back.
   */
  import { onMount } from 'svelte';
  import { chooseFolder } from '$lib/pickFolder';
  import { formatBytes } from '$lib/stores/backup.svelte';
  import ManagedWhy from './ManagedWhy.svelte';
  import BoothFolderStep from './BoothFolderStep.svelte';

  interface SampleRelease { releaseId: string; title: string; artist: string; files: number; bytes: number; reasons: string[] }
  interface Status {
    folder: { path: string; chosen: boolean; hasFiles: boolean; suggested: string };
    running: { sample: boolean; releasesTotal: number; releasesDone: number; bytesTotal: number; bytesDone: number } | null;
    lastRun: { state: string; finishedAt: string | null; done: number; failed: { releaseId: string; title: string; error: string }[]; error: string | null } | null;
    resumable: { runId: string; pending: number } | null;
    owned: { releaseId: string; title: string; artist: string; files: number; copies: number; loose?: true }[];
    /** Are your changes saved in Booth's files: how many are waiting, which couldn't be saved. */
    fileWrites: { pending: number; offline: boolean; failed: { title: string; error: string }[] };
  }

  let status = $state<Status | null>(null);
  let sample = $state<{ seed: number; releases: SampleRelease[] } | null>(null);
  let folderChoice = $state('~/Music/Booth/Library');
  let problem = $state<string | null>(null);
  let busy = $state(false);
  let undoing = $state<{ releaseId: string; files: number } | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function load() {
    try { status = await fetch('/api/takeover').then((r) => r.json()); } catch { /* keep the last */ }
    if (timer) clearTimeout(timer);
    if (status?.running || status?.fileWrites.pending) timer = setTimeout(() => void load(), status.fileWrites.offline && !status.running ? 10_000 : 1500);
  }

  async function draw() {
    sample = await fetch(`/api/takeover/sample?seed=${Date.now()}`).then((r) => r.json());
    if (status?.folder.chosen) folderChoice = status.folder.path;
    else if (status?.folder.suggested) folderChoice = status.folder.suggested;
  }

  async function pickFolder() {
    const r = await chooseFolder('Choose where Booth keeps the files it manages', '~/Music');
    if (r.error) { problem = r.error; return; }
    if (r.path) folderChoice = r.path;
  }

  async function start() {
    if (!sample) return;
    busy = true;
    problem = null;
    try {
      if (!status?.folder.chosen || folderChoice !== status.folder.path) {
        const res = await fetch('/api/takeover/folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: folderChoice }) });
        if (!res.ok) { problem = (await res.json()).error ?? 'That folder won’t do.'; return; }
      }
      const res = await fetch('/api/takeover', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ releaseIds: sample.releases.map((r) => r.releaseId), sample: true }) });
      if (!res.ok) { problem = (await res.json()).error ?? 'Couldn’t start.'; return; }
      sample = null;
      await load();
    } finally {
      busy = false;
    }
  }

  async function undo(releaseId: string) {
    busy = true;
    const res = await fetch(`/api/takeover/release/${encodeURIComponent(releaseId)}`, { method: 'DELETE' });
    busy = false;
    undoing = null;
    problem = res.ok ? null : ((await res.json()).error ?? 'Couldn’t go back.');
    await load();
  }

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const ownedReleases = $derived(status?.owned.filter((o) => !o.loose).length ?? 0);
  const ownedTracks = $derived(status?.owned.filter((o) => o.loose).length ?? 0);
  const sampleBytes = $derived(sample?.releases.reduce((n, r) => n + r.bytes, 0) ?? 0);
  onMount(() => { void load(); return () => { if (timer) clearTimeout(timer); }; });
</script>

<section class="takeover">
  <div class="line"><span class="label">Booth’s folder</span>
    {#if status?.folder.chosen}<span class="name" title={status.folder.path}>{status.folder.path}</span>{/if}</div>

  {#if status?.running}
    <div class="muted"><span class="spinner" aria-hidden="true"></span>Copying into Booth’s folder… {status.running.releasesDone} of {status.running.releasesTotal} releases · {formatBytes(status.running.bytesDone)} of {formatBytes(status.running.bytesTotal)}</div>
    <progress max={status.running.releasesTotal || 1} value={status.running.releasesDone}></progress>
    <button class="button secondary" onclick={async () => { await fetch('/api/takeover/stop', { method: 'POST' }); await load(); }}>Stop after this release</button>
  {:else if sample && status && !status.folder.chosen}
    <!-- The first time, where the copies go is its own question (BOO-182). -->
    <ManagedWhy />
    <BoothFolderStep suggested={status.folder.suggested} needBytes={sampleBytes}
      onChosen={async (path) => { folderChoice = path; await load(); }}
      onCancel={() => (sample = null)} />
  {:else if sample}
    <ManagedWhy />
    <p class="after">Other apps, like rekordbox, keep using the originals until you hand over, so they won’t see changes Booth makes to these releases.</p>
    <ul class="sample">
      {#each sample.releases as r (r.releaseId)}
        <li><span class="rtitle">{r.title}</span> <span class="sub">— {r.artist} · {r.files} file{r.files === 1 ? '' : 's'}</span>
          {#if r.reasons.length}<div class="reasons">{r.reasons.join(' · ')}</div>{/if}</li>
      {/each}
    </ul>
    <div class="row"><button class="link" onclick={draw} disabled={busy}>draw again</button><span class="muted inline">{formatBytes(sampleBytes)} to copy</span></div>
    <div class="line folder-line"><span class="muted inline">Booth’s folder:</span> <span class="name">{folderChoice}</span>
      {#if !status?.folder.hasFiles}<button class="link" onclick={pickFolder}>choose…</button>{/if}</div>
    <div class="row">
      <button class="button primary" disabled={busy || !sample.releases.length} onclick={start}>{busy ? 'Starting…' : `Let Booth manage ${sample.releases.length} releases`}</button>
      <button class="link" onclick={() => (sample = null)}>cancel</button>
    </div>
  {:else if status}
    {#if !status.owned.length}
      <p>Booth reads your music where it is: those releases are <em>linked</em>. Letting Booth manage a release means its stars, notes and edits live in the files themselves. Try it on a few releases first; you can go back on any of them.</p>
    {/if}
    {#if status.lastRun && (status.lastRun.failed.length || status.lastRun.error || status.lastRun.state === 'stopped')}
      <p class="warn">
        {#if status.lastRun.state === 'stopped'}Copying was stopped; {status.lastRun.done} release{status.lastRun.done === 1 ? '' : 's'} done.{/if}
        {#if status.lastRun.error}{status.lastRun.error}{/if}
        {#if status.lastRun.failed.length}{status.lastRun.failed.length} release{status.lastRun.failed.length === 1 ? '' : 's'} couldn’t be copied and stayed linked; Needs attention says why.{/if}
      </p>
    {/if}
    {#if status.resumable}
      <div class="row"><button class="button primary" onclick={async () => { problem = null; const r = await fetch('/api/takeover/resume', { method: 'POST' }); if (!r.ok) problem = 'Couldn’t carry on.'; await load(); }}>Carry on ({status.resumable.pending} left)</button></div>
    {/if}
    <div class="row"><button class="button secondary" onclick={draw}>{status.owned.length ? 'Let Booth manage a few more…' : `Try it on a few releases…`}</button></div>
    {#if status.owned.length}
      <div class="owned-head muted">{[ownedReleases ? plural(ownedReleases, 'release', 'releases') : '', ownedTracks ? plural(ownedTracks, 'track', 'tracks') : ''].filter(Boolean).join(' and ')} managed by Booth</div>
      {#if status.fileWrites.offline && status.fileWrites.pending}
        <div class="check problem">Booth’s folder can’t be reached right now. Is its drive plugged in? Your changes will be saved into {plural(status.fileWrites.pending, 'file', 'files')} when it’s back.</div>
      {:else if status.fileWrites.failed.length}
        {@const failed = status.fileWrites.failed}
        <div class="check problem">Couldn’t save your changes into {plural(failed.length, 'file', 'files')}. Booth tries again after your next edit or a restart.
          {#each failed.slice(0, 5) as f}<span class="sub">{f.title}: {f.error}</span>{/each}</div>
      {:else if status.fileWrites.pending}
        <div class="check muted">Saving your changes into {plural(status.fileWrites.pending, 'file', 'files')}…</div>
      {/if}
      {#each status.owned as o (o.releaseId)}
        <div class="owned">
          <span class="rtitle">{o.title}</span> <span class="sub">— {o.artist}{o.loose ? ' · track' : ''}</span>
          {#if o.copies < o.files}
            <span class="sub right">added through Add to Library</span>
          {:else if undoing?.releaseId === o.releaseId}
            <span class="confirm">{o.loose ? 'The track goes back to its linked file' : 'The tracks go back to the linked files'} and Booth deletes its {o.files} cop{o.files === 1 ? 'y' : 'ies'}. Stars, notes and playlists stay.
              <button class="button secondary" disabled={busy} onclick={() => undo(o.releaseId)}>Go back</button>
              <button class="link" onclick={() => (undoing = null)}>cancel</button></span>
          {:else}
            <button class="link right" onclick={() => (undoing = { releaseId: o.releaseId, files: o.files })}>go back…</button>
          {/if}
        </div>
      {/each}
    {/if}
  {/if}
  {#if problem}<p class="problem">{problem}</p>{/if}
</section>

<style>
  .takeover { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
  .line { line-height: 1.6; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .label { color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; font-size: 11px; }
  .name { color: var(--text); font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 70%; }
  .muted { color: var(--text-subtle); display: block; }
  .muted.inline { display: inline; }
  .after { margin-top: 8px; }
  p { margin: 0 0 8px; line-height: 1.5; color: var(--text-muted); }
  .warn { color: var(--warn, #d69a2c); font-size: 12px; }
  .problem { color: var(--danger); margin-top: 8px; }
  progress { width: 100%; height: 6px; margin: 4px 0 8px; }
  .row { display: flex; gap: 12px; align-items: center; margin-top: 6px; flex-wrap: wrap; }
  .folder-line { margin-top: 8px; }
  .sample { list-style: none; padding: 0; margin: 6px 0; }
  .sample li { padding: 4px 0; border-top: 1px solid var(--border); }
  .rtitle { color: var(--text); }
  .sub { color: var(--text-subtle); font-size: 12px; }
  .check { font-size: 12px; margin: 2px 0 6px; }
  .check .sub { display: block; }
  .reasons { color: var(--text-subtle); font-size: 11px; }
  .owned-head { margin-top: 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; }
  .owned { display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; padding: 3px 0; }
  .confirm { flex-basis: 100%; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; color: var(--text-muted); font-size: 12px; }
  .right { margin-left: auto; }
  .link { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; }
  .button {
    display: inline-flex; align-items: center; height: 28px; padding: 0 12px;
    border-radius: var(--radius); font-weight: 500; border: 1px solid transparent; white-space: nowrap; cursor: pointer;
  }
  .button.secondary { background: var(--bg-input); border-color: var(--border-strong); color: var(--text); }
  .button.primary { background: var(--bg-input); border-color: var(--accent); color: var(--accent); }
  .button:disabled { opacity: 0.5; cursor: default; }
  .spinner {
    display: inline-block; width: 10px; height: 10px; margin-right: 6px; vertical-align: -1px;
    border: 1.5px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
</style>
