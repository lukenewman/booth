<script lang="ts">
  import BandcampPanel from './BandcampPanel.svelte';
  import RekordboxPanel from './RekordboxPanel.svelte';
  import AnalysisPanel from './AnalysisPanel.svelte';
  import FolderSourcesPanel from './FolderSourcesPanel.svelte';
  import BackupPanel from './BackupPanel.svelte';
  import TakeoverPanel from './TakeoverPanel.svelte';
  import PlaylistImportPanel from './PlaylistImportPanel.svelte';
  // The Mac's Booth Cloud panel; the phone app has none. The flag is spelled out (not CLOUD from
  // $lib/cloudMode): only a literal the build folds keeps the panel, and the QR-code library it
  // loads, out of the cloud bundle.
  const cloudPanel = import.meta.env.VITE_BOOTH_CLOUD === '1' ? null : import('./CloudPanel.svelte');
  /**
   * Right-pane surface shown when a Sources rail item is selected with no
   * entity highlighted. Lists recent sync_run rows for that source.
   */
  interface SyncRun {
    id: string;
    source: string;
    started_at: string;
    finished_at: string | null;
    summary: {
      rowsIn: number;
      releasesUpserted: number;
      tracksUpserted: number;
      releasesDeleted: number;
      tracksDeleted: number;
      conflicts: number;
      conflictDetails?: {
        kind: string;
        name: string;
        reason: 'id held by another record' | 'entity already linked';
        entity: string;
        heldBy: string;
      }[];
      removed?: { kind: string; name: string }[];
      input?: { path: string; mtime: string; generatedAt?: string };
      stale?: boolean;
      analysis?:
        | { state: 'unavailable'; pending: number }
        | { state: 'running'; pending: number }
        | {
            state: 'done';
            analysed: number;
            lowConfidence: number;
            missingFile: number;
            failed: number;
          };
      ingest?: {
        ingested: number;
        waiting: number;
        failed: { path: string; error: string }[];
        tracked: number;
        alreadyHave?: number;
      };
      findings?: { new: number; cleared: number; open: number };
    } | null;
    error: string | null;
  }

  let {
    sourceId,
    sourceName,
    isStub = false,
    syncing = false,
    reloadKey = 0,
  }: {
    sourceId: string;
    sourceName: string;
    isStub?: boolean;
    syncing?: boolean;
    reloadKey?: number;
  } = $props();

  let runs = $state<SyncRun[]>([]);
  let loading = $state(false);

  async function load() {
    if (isStub) {
      runs = [];
      return;
    }
    loading = true;
    try {
      const res = await fetch(`/api/sources/${sourceId}/runs?limit=20`).then((r) =>
        r.json(),
      );
      runs = res.items ?? [];
    } finally {
      loading = false;
    }
  }

  // Syncs the app starts itself (at start, on its schedule) and analysis that
  // carries on after a sync update the list while you look: quickly while
  // something is in progress, otherwise every minute.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const inProgress = () => runs.some((r) => !r.finished_at || r.summary?.analysis?.state === 'running');
  let generation = 0;
  async function poll(gen: number) {
    await load().catch(() => {});
    if (gen === generation) timer = setTimeout(() => void poll(gen), inProgress() ? 2000 : 60000);
  }

  $effect(() => {
    // Re-fetch whenever the selected source changes or the parent bumps reloadKey
    // (e.g. after a manual sync via the chip completes).
    sourceId;
    reloadKey;
    const gen = ++generation;
    void poll(gen);
    return () => { generation++; if (timer) clearTimeout(timer); timer = null; };
  });

  function relativeTime(iso: string): string {
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    const m = Math.floor(seconds / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }

  function durationLabel(started: string, finished: string | null): string {
    if (!finished) return '—';
    const ms = new Date(finished).getTime() - new Date(started).getTime();
    if (ms < 1000) return `${ms}ms`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${Math.round(s % 60)}s`;
  }

  function summaryLabel(run: SyncRun): string {
    if (run.error) return run.error;
    if (!run.summary) return '…';
    const s = run.summary;
    const parts: string[] = [];
    if (s.tracksUpserted) parts.push(`${s.tracksUpserted} tracks`);
    if (s.releasesUpserted) parts.push(`${s.releasesUpserted} releases`);
    if (s.tracksDeleted || s.releasesDeleted) {
      parts.push(`−${s.tracksDeleted + s.releasesDeleted}`);
    }
    if (s.conflicts) parts.push(`${s.conflicts} conflicts`);
    return parts.length ? parts.join(' · ') : 'no changes';
  }

  /**
   * A stale run succeeded but re-read an input file that hadn't changed since
   * the run before it, so it cannot have picked up anything new. Name the file
   * and its age — that's what tells you which export went cold.
   */
  function staleLabel(run: SyncRun): string | null {
    if (run.error || !run.summary?.stale) return null;
    const input = run.summary.input;
    if (!input) return 'input unchanged since the previous sync';
    const stamp = input.generatedAt ?? input.mtime;
    const days = Math.floor((Date.now() - new Date(stamp).getTime()) / 86_400_000);
    const age = days >= 1 ? `${days}d old` : 'unchanged';
    return `${input.path.split('/').pop()} ${age} — unchanged since the previous sync`;
  }
  /**
   * Tempo analysis runs behind the sync, so its outcome lands on a row already
   * marked finished. `unavailable` is the case worth being loud about: without
   * it a missing ffmpeg means BPMs silently never appear and nothing says why.
   */
  function analysisLabel(run: SyncRun): { text: string; warn: boolean } | null {
    const a = run.summary?.analysis;
    if (!a || run.error) return null;
    if (a.state === 'unavailable') {
      return {
        text: `${a.pending} tracks not analysed — ffmpeg not installed`,
        warn: true,
      };
    }
    if (a.state === 'running') return { text: `analysing ${a.pending} tracks…`, warn: false };
    const parts = [`${a.analysed} analysed`];
    if (a.lowConfidence) parts.push(`${a.lowConfidence} no clear pulse`);
    if (a.failed) parts.push(`${a.failed} failed`);
    return { text: parts.join(' · '), warn: false };
  }
  /**
   * Drop-folder activity. Only worth a line when something happened: a run that
   * ingested nothing and has nothing waiting says the same as no line at all.
   * A failed import is the loud case — the file is still sitting in the inbox
   * and nothing else will tell you it didn't make it.
   */
  /**
   * Which records a run deleted or couldn't link. Older runs only kept counts,
   * so this is empty for them and the row shows no disclosure.
   */
  function detailLines(run: SyncRun): { removed: string[]; conflicts: string[]; more: number } | null {
    const s = run.summary;
    if (!s || run.error) return null;
    const removed = (s.removed ?? []).map((r) => `${r.name} (${r.kind})`);
    // Both sides usually carry the same name (a duplicate file, a year that
    // changed), so only name the other side when it differs.
    const conflicts = (s.conflictDetails ?? []).map((c) =>
      c.reason === 'entity already linked'
        ? c.entity === c.name
          ? `${c.name} — duplicate: another copy is already linked`
          : `${c.name} — matched ${c.entity}, which another record already holds`
        : c.heldBy === c.name
          ? `${c.name} — still linked to an older record of the same name`
          : `${c.name} — its id is still linked to ${c.heldBy}`,
    );
    if (!removed.length && !conflicts.length) return null;
    const more =
      Math.max(0, s.tracksDeleted + s.releasesDeleted - removed.length) +
      Math.max(0, s.conflicts - conflicts.length);
    return { removed, conflicts, more };
  }

  function ingestLabel(run: SyncRun): { text: string; warn: boolean } | null {
    const i = run.summary?.ingest;
    if (!i || run.error) return null;
    if (i.failed.length > 0) {
      return {
        text: `${i.failed.length} could not be imported — still in the inbox`,
        warn: true,
      };
    }
    const parts: string[] = [];
    if (i.ingested) parts.push(`${i.ingested} dropped in`);
    if (i.waiting) parts.push(`${i.waiting} still copying`);
    if (i.alreadyHave) parts.push(`${i.alreadyHave} already in Booth, left in the drop folder’s “Already in Booth” folder`);
    if (parts.length === 0) return null;
    return { text: parts.join(' · '), warn: false };
  }

  /** What this run added to (or took off) the Needs attention list. Silent when nothing changed. */
  function findingsLabel(run: SyncRun): { text: string; warn: boolean } | null {
    const f = run.summary?.findings;
    if (!f || run.error || (f.new === 0 && f.cleared === 0)) return null;
    const parts: string[] = [];
    if (f.new) parts.push(`${f.new} new to review`);
    if (f.cleared) parts.push(`${f.cleared} resolved ${f.cleared === 1 ? 'itself' : 'themselves'}`);
    return { text: parts.join(' · '), warn: f.new > 0 };
  }
</script>

<div class="history">
  <div class="header">
    <span class="dot {sourceId}"></span>
    <span class="name">{sourceName}</span>
    <span class="caption">Sync history</span>
  </div>

  {#if sourceId === 'local'}<BandcampPanel /><RekordboxPanel onConnected={() => void load()} /><AnalysisPanel /><FolderSourcesPanel onChanged={() => void load()} /><PlaylistImportPanel /><PlaylistImportPanel source="rekordbox" app="rekordbox" /><BackupPanel />{#await cloudPanel then m}{#if m}<m.default />{/if}{:catch}<p class="cloud-panel-failed" role="alert">The Booth Cloud panel didn’t load. Reload the page to try again.</p>{/await}<TakeoverPanel />{/if}

  {#snippet runRow(run: SyncRun)}
    {@const stale = staleLabel(run)}
    {@const analysis = analysisLabel(run)}
    {@const ingest = ingestLabel(run)}
    {@const findings = findingsLabel(run)}
    {@const details = detailLines(run)}
    <div
      class="row"
      class:errored={!!run.error}
      class:stale={!!stale || !!analysis?.warn || !!ingest?.warn}
    >
      <span class="status" aria-hidden="true"
        >{run.error ? '✗' : stale || analysis?.warn || ingest?.warn ? '⚠' : run.finished_at ? '✓' : '…'}</span
      >
      <span class="when" title={run.started_at}>{relativeTime(run.started_at)}</span>
      <span class="dur">{durationLabel(run.started_at, run.finished_at)}</span>
      <span class="summary" class:err={!!run.error}>{summaryLabel(run)}</span>
      {#if stale}
        <span class="warn" title={run.summary?.input?.path}>{stale}</span>
      {/if}
      {#if analysis}
        <span
          class="warn"
          class:muted={!analysis.warn}
          title={analysis.warn ? 'Install ffmpeg (brew install ffmpeg) to compute BPM from audio' : undefined}
        >{analysis.text}</span>
      {/if}
      {#if ingest}
        <span
          class="warn"
          class:muted={!ingest.warn}
          title={ingest.warn ? run.summary?.ingest?.failed.map((f) => `${f.path}: ${f.error}`).join('\n') : undefined}
        >{ingest.text}</span>
      {/if}
      {#if findings}
        <span class="warn" class:muted={!findings.warn} title="Library → Needs attention">{findings.text}</span>
      {/if}
      {#if details}
        <details class="details">
          <summary>Details</summary>
          {#if details.removed.length}
            <div class="group">Removed</div>
            <ul>{#each details.removed as line}<li>{line}</li>{/each}</ul>
          {/if}
          {#if details.conflicts.length}
            <div class="group">Conflicts</div>
            <ul>{#each details.conflicts as line}<li>{line}</li>{/each}</ul>
          {/if}
          {#if details.more}<div class="more">and {details.more} more</div>{/if}
        </details>
      {/if}
    </div>
  {/snippet}

  {#if isStub}
    <div class="empty">Source not yet implemented.</div>
  {:else if syncing}
    <div class="row syncing">
      <span class="spinner" aria-hidden="true"></span>
      <span class="when">Running…</span>
    </div>
    {#each runs as run (run.id)}
      {@render runRow(run)}
    {/each}
  {:else if loading && runs.length === 0}
    <div class="empty">Loading…</div>
  {:else if runs.length === 0}
    <div class="empty">No sync runs yet.</div>
  {:else}
    {#each runs as run (run.id)}
      {@render runRow(run)}
    {/each}
  {/if}
</div>

<style>
  .cloud-panel-failed { color: var(--text-muted); font-size: 12px; margin: 12px 0; }
  .history {
    padding: 18px 20px 24px;
    overflow-y: auto;
    height: 100%;
    font-size: 12px;
  }
  .header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
  }
  .name { color: var(--text); font-weight: 600; }
  .caption { color: var(--text-subtle); margin-left: auto; text-transform: none; letter-spacing: 0; }

  .dot {
    width: 6px; height: 6px; border-radius: 50%;
    flex-shrink: 0;
  }
  .dot.discogs   { background: var(--src-discogs); }
  .dot.local    { background: var(--src-local); }

  .row {
    display: grid;
    grid-template-columns: 14px 1fr auto;
    grid-template-rows: auto auto auto;
    grid-template-areas:
      "status when dur"
      ".      summary summary"
      ".      warn    warn";
    column-gap: 10px;
    row-gap: 2px;
    padding: 7px 0;
    border-bottom: 1px solid var(--border);
  }
  .row.errored .status { color: var(--danger); }
  .row.stale .status { color: var(--warn, #d69a2c); }
  /* A finished analysis is information, not a warning — same slot, quieter. */
  .warn.muted { color: var(--text-subtle); }
  .warn {
    grid-area: warn;
    color: var(--warn, #d69a2c);
    font-size: 11px;
    margin-top: 1px;
  }
  .status { grid-area: status; color: var(--text-subtle); font-size: 11px; }
  .when { grid-area: when; color: var(--text); }
  .dur {
    grid-area: dur;
    color: var(--text-subtle);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .summary {
    grid-area: summary;
    color: var(--text-muted);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .summary.err {
    color: var(--danger);
    white-space: normal;
  }

  .details {
    grid-column: 2 / -1;
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 2px;
  }
  .details summary {
    cursor: pointer;
    color: var(--text-subtle);
    width: fit-content;
  }
  .details .group {
    margin-top: 6px;
    color: var(--text-subtle);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-size: 10px;
  }
  .details ul {
    margin: 2px 0 0;
    padding-left: 14px;
    user-select: text;
  }
  .details li { padding: 1px 0; overflow-wrap: anywhere; }
  .details .more { margin-top: 4px; color: var(--text-subtle); }

  .row.syncing { color: var(--text-muted); }

  .empty {
    color: var(--text-subtle);
    font-size: 11px;
    padding: 8px 0;
  }

  .spinner {
    grid-area: status;
    display: inline-block;
    width: 9px;
    height: 9px;
    border: 1.5px solid currentColor;
    border-top-color: transparent;
    border-radius: 50%;
    animation: spin 0.75s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
