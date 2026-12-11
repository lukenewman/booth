<script lang="ts">
  import TakeoverControl from './TakeoverControl.svelte';
  import { CLOUD } from '$lib/cloudMode';
  import SourcePanel from './SourcePanel.svelte';
  import TapTempo from './TapTempo.svelte';
  import { PITCH_RANGES } from '$lib/pitch';
  import { bpmProviderLabel, formatBpm, formatBpmRange, type ResolvedBpm } from '$lib/bpm';
  import { facetLabel, facetValue } from '$lib/facetLabel';
  import { analyse, fromBoothAnalysis } from '$lib/analysis';
  import { keyProviderLabel, type ResolvedKey } from '$lib/musicalKey';

  interface SourceLink { source: string; external_id: string; external_url: string | null; match_method: string; }
  interface Facet { source: string; key: string; value: string; }
  // thumb_url was omitted here while the slot rendered a hardcoded "cov"
  // placeholder — getTrackDetail has always returned it on the release row.
  interface ParentRelease {
    id: string;
    title: string;
    artist: string;
    year: number | null;
    thumb_url?: string | null;
    cover_url?: string | null;
  }
  interface Track { id: string; title: string; artist: string; duration_ms: number | null; }
  interface SourceMeta { id: string; name: string; isStub: boolean; }

  let {
    track,
    sources,
    facets,
    release,
    bpm = null,
    musicalKey = null,
    sourceMeta,
    onReleaseSelect,
    onRename,
  }: {
    track: Track;
    sources: SourceLink[];
    facets: Facet[];
    release: ParentRelease | null;
    bpm?: ResolvedBpm | null;
    /** The key shown: Booth's, else rekordbox's, else the file tag's (BOO-143). */
    musicalKey?: ResolvedKey | null;
    sourceMeta: SourceMeta[];
    onReleaseSelect?: (releaseId: string) => void;
    /** Rename a managed track (written into its file). Resolves to the reason when it couldn't be done. */
    onRename?: (trackId: string, next: { title: string; artist: string }) => Promise<string | null>;
  } = $props();

  // Renaming is offered when the track's file is Booth's own (a managed
  // release, or a loose track Booth manages): its names live in that file.
  let managed = $state(false);
  let renaming = $state(false);
  let renameProblem = $state<string | null>(null);
  let draft = $state({ title: '', artist: '' });
  $effect(() => {
    const unit = release ? release.id : `track:${track.id}`;
    managed = false; renaming = false; renameProblem = null;
    // The cloud has no files to manage or rename (and would answer needs-Mac).
    if (CLOUD) return;
    fetch(`/api/takeover/release/${encodeURIComponent(unit)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => { if (st && unit === (release ? release.id : `track:${track.id}`)) managed = st.owned > 0 && st.inPlace === 0; })
      .catch(() => {});
  });
  async function commitRename() {
    const next = { title: draft.title.trim(), artist: draft.artist.trim() };
    if (!next.title || !next.artist) { renameProblem = 'A track needs a title and an artist.'; return; }
    if (next.title === track.title && next.artist === track.artist) { renaming = false; return; }
    renameProblem = (await onRename?.(track.id, next)) ?? null;
    if (!renameProblem) renaming = false;
  }
  const renameKeys = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') void commitRename();
    if (e.key === 'Escape') renaming = false;
  };

  /**
   * A tap saved here should show immediately rather than waiting for the pane
   * to be re-fetched. Keyed by track id so the override cannot bleed onto the
   * next track when the same component instance is reused.
   */
  let override = $state<{ id: string; bpm: ResolvedBpm | null } | null>(null);
  const shownBpm = $derived(
    override && override.id === track.id ? override.bpm : bpm,
  );

  async function clearTap() {
    const res = await fetch(`/api/library/tracks/${track.id}/bpm`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bpm: null }),
    });
    if (res.ok) override = { id: track.id, bpm: null };
  }

  function facetRowsFor(sourceId: string) {
    const monoKeys = new Set(['bitRate', 'sampleRate']);
    return facets
      .filter((f) => f.source === sourceId)
      .map((f) => ({
        key: facetLabel(f.key),
        value: facetValue(f.value),
        mono: monoKeys.has(f.key),
      }));
  }

  /** What rekordbox's export says about this track: key, whether it has a grid, how many cues. */
  const rekordbox = $derived.by(() => {
    const rb = facets.filter((f) => f.source === 'rekordbox');
    if (!rb.length) return null;
    const get = (k: string) => { const f = rb.find((x) => x.key === k); try { return f ? JSON.parse(f.value) : null; } catch { return null; } };
    const cues = get('cues') as unknown[] | null;
    return { key: get('key') as string | null, grid: !!get('grid'), cues: cues?.length ?? 0 };
  });

  function durationLabel(ms: number | null): string {
    if (!ms) return '—';
    const s = Math.round(ms / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  const ALL_SOURCE_IDS = ['discogs', 'local'];

  const sourcesById = $derived(new Map(sources.map((s) => [s.source, s])));
  const metaById = $derived(new Map(sourceMeta.map((m) => [m.id, m])));
</script>

<div class="detail">
  {#if release}
    <button class="breadcrumb" onclick={() => onReleaseSelect?.(release.id)}>
      ← {release.title}
    </button>
  {/if}

  {#if renaming}
    <!-- svelte-ignore a11y_autofocus -->
    <input class="title rename-input" bind:value={draft.title} autofocus aria-label="Track title" onkeydown={renameKeys} />
    <input class="artist rename-input" bind:value={draft.artist} aria-label="Track artist" onkeydown={renameKeys} />
    <div class="rename-actions">
      <button type="button" class="rename-save" onclick={() => void commitRename()}>Rename</button>
      <button type="button" class="rename-cancel" onclick={() => (renaming = false)}>cancel</button>
      <span class="rename-note">Written into its file.</span>
    </div>
    {#if renameProblem}<div class="rename-problem">{renameProblem}</div>{/if}
  {:else if onRename && managed}
    <button type="button" class="title title-edit" title="Rename (written into its file)" onclick={() => { draft = { title: track.title, artist: track.artist }; renaming = true; }}>{track.title}</button>
    <div class="artist">{track.artist} · {durationLabel(track.duration_ms)}</div>
  {:else}
    <div class="title" title={onRename ? 'Let Booth manage this release to rename it' : undefined}>{track.title}</div>
    <div class="artist">{track.artist} · {durationLabel(track.duration_ms)}</div>
  {/if}
  {#if !release && !CLOUD}
    <!-- A track with no release is managed on its own. -->
    <TakeoverControl releaseId={`track:${track.id}`} onState={(st) => (managed = st.owned > 0 && st.inPlace === 0)} />
  {/if}

  {#if shownBpm}
    <!-- The detail pane is the one surface with room to answer "what can I mix
         this with" in full, so both fader ranges are spelled out rather than
         only the one the player happens to be set to. -->
    <div class="tempo">
      <div class="tempo-head">
        <span class="tempo-value">{formatBpm(shownBpm.value)}</span>
        <span class="tempo-unit">BPM</span>
        <span class="tempo-src">{bpmProviderLabel(shownBpm.provider)}</span>
      </div>
      {#each PITCH_RANGES as range}
        <div class="tempo-row">
          <span class="tempo-range">±{range}%</span>
          <span class="tempo-span">{formatBpmRange(shownBpm.value, range)}</span>
        </div>
      {/each}
      {#if shownBpm.provider === 'tapped'}
        <!-- Tapping only fills blanks, so clearing is how you re-measure. -->
        <button class="tempo-clear" onclick={clearTap}>clear and re-tap</button>
      {/if}
    </div>
  {:else}
    <TapTempo
      trackId={track.id}
      onSaved={(value) => (override = { id: track.id, bpm: { value, provider: 'tapped' } })}
    />
  {/if}
  {#if !CLOUD && !fromBoothAnalysis(shownBpm?.provider)}
    <button type="button" class="analyse" title="Booth works out the BPM, beat grid and waveform" onclick={() => void analyse({ kind: 'track', id: track.id })}>Analyse this track</button>
  {/if}
  {#if musicalKey}
    <div class="key-line">
      <span>key <strong>{musicalKey.key}</strong></span>
      <span class="tempo-src">{keyProviderLabel(musicalKey.provider)}</span>
    </div>
  {/if}
  {#if rekordbox}
    <div class="rekordbox-line">
      <span class="tempo-src">rekordbox</span>
      {#if rekordbox.key && rekordbox.key !== musicalKey?.key}<span>key <strong>{rekordbox.key}</strong></span>{/if}
      {#if rekordbox.grid}<span>beat grid</span>{/if}
      {#if rekordbox.cues}<span>{rekordbox.cues} cue{rekordbox.cues === 1 ? '' : 's'}</span>{/if}
    </div>
  {/if}

  {#if release}
    <button class="parent-card" onclick={() => onReleaseSelect?.(release.id)}>
      <div class="parent-cover">
        {#if release.thumb_url ?? release.cover_url}
          <img src={release.thumb_url ?? release.cover_url} alt="" loading="lazy">
        {/if}
      </div>
      <div class="parent-meta">
        <div class="parent-title">{release.title}</div>
        <div class="parent-artist">{release.artist}{release.year ? ` · ${release.year}` : ''}</div>
      </div>
    </button>
  {/if}

  {#each ALL_SOURCE_IDS as sid}
    {@const link = sourcesById.get(sid)}
    {@const meta = metaById.get(sid)}
    {#if meta}
      <!-- Only sources that actually link this track; an empty card per
           unlinked source fills the pane to say nothing. -->
      {#if link}
        <SourcePanel
          sourceId={sid}
          sourceName={meta.name}
          isStub={meta.isStub && !link}
          externalUrl={link?.external_url ?? null}
          facets={link ? facetRowsFor(sid) : []}
        />
      {/if}
    {/if}
  {/each}
</div>

<style>
  .detail { padding: 18px 20px 24px; overflow-y: auto; height: 100%; }
  .breadcrumb {
    background: transparent; border: 0; color: var(--text-muted);
    padding: 0 0 8px;
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .breadcrumb:hover { color: var(--text); }
  .title {
    font-size: 15px; font-weight: 600;
    color: var(--text);
    margin-bottom: 2px;
    line-height: 1.3;
  }
  .artist { color: var(--text-muted); font-size: 13px; margin-bottom: 14px; }
  .title-edit { background: none; border: 0; padding: 0; text-align: left; font-family: inherit; cursor: text; border-bottom: 1px dashed transparent; display: block; }
  .title-edit:hover { border-bottom-color: var(--text-subtle); }
  .rename-input { display: block; width: 100%; background: var(--bg-input); border: 1px solid var(--accent); border-radius: 4px; padding: 1px 6px; font-family: inherit; outline: none; color: var(--text); margin-bottom: 4px; }
  .rename-actions { display: flex; gap: 8px; align-items: baseline; margin-bottom: 12px; font-size: 12px; flex-wrap: wrap; }
  .rename-save { font: inherit; font-size: 12px; cursor: pointer; border-radius: var(--radius); padding: 2px 8px; background: var(--bg-input); border: 1px solid var(--accent); color: var(--accent); }
  .rename-cancel { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; text-decoration: underline; }
  .rename-note { color: var(--text-subtle); font-size: 11px; }
  .rename-problem { color: var(--danger); font-size: 12px; margin-bottom: 8px; }
  .tempo {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 8px 10px;
    margin-bottom: 12px;
  }
  .tempo-head { display: flex; align-items: baseline; gap: 5px; }
  .tempo-value {
    font-size: 18px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text);
    line-height: 1;
  }
  .tempo-unit { font-size: 10px; color: var(--text-muted); letter-spacing: 0.05em; }
  .tempo-src { margin-left: auto; font-size: 10px; color: var(--text-subtle); }
  .rekordbox-line { display: flex; gap: 10px; align-items: baseline; font-size: 12px; color: var(--text-muted); margin: -4px 0 14px; }
  .rekordbox-line .tempo-src { margin-left: 0; text-transform: uppercase; letter-spacing: 0.06em; }
  .key-line { display: flex; gap: 10px; align-items: baseline; font-size: 12px; color: var(--text-muted); margin: -4px 0 8px; }
  .key-line strong { color: var(--text); }
  .tempo-row {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text-subtle);
    margin-top: 3px;
  }
  .tempo-span { color: var(--text-muted); }
  .analyse {
    display: block;
    margin: 4px 0 10px;
    font-size: 11px;
    color: var(--text-subtle);
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
  }
  .analyse:hover { color: var(--text); text-decoration: underline; }
  .tempo-clear {
    margin-top: 6px;
    font-size: 10px;
    color: var(--text-subtle);
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
  }
  .tempo-clear:hover { color: var(--text-muted); }

  .parent-card {
    display: flex;
    gap: 10px;
    width: 100%;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 8px;
    cursor: pointer;
    margin-bottom: 12px;
    align-items: center;
    text-align: left;
    color: inherit;
    font-family: inherit;
  }
  .parent-card:hover { border-color: var(--text-muted); }
  .parent-cover img { width: 100%; height: 100%; object-fit: cover; display: block; border-radius: 3px; }
  .parent-cover {
    width: 48px; height: 48px;
    overflow: hidden;
    background: var(--bg);
    border-radius: 3px;
    display: flex; align-items: center; justify-content: center;
    color: var(--text-subtle);
    font-size: 9px;
    flex-shrink: 0;
  }
  .parent-meta { min-width: 0; }
  .parent-title {
    color: var(--text);
    font-size: 12px;
    font-weight: 500;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .parent-artist {
    color: var(--text-muted);
    font-size: 11px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
</style>
