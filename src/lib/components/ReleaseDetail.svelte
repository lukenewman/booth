<script lang="ts">
  import TakeoverControl from './TakeoverControl.svelte';
  import StylePill from './StylePill.svelte';
  import TagEditor from './TagEditor.svelte';
  import { display } from '$lib/genres';
  import { BACKGROUND_HEADER } from '$lib/cloud/fetch';
  import { explorerState } from '$lib/stores/explorerState.svelte';
  import { formatBpm, type ResolvedBpm } from '$lib/bpm';
  import { untrack } from 'svelte';
  import SourceGrid from './SourceGrid.svelte';
  import StarButton from './StarButton.svelte';
  import TrackNote from './TrackNote.svelte';
  import MissingMark from './MissingMark.svelte';
  import TapTempo from './TapTempo.svelte';
  import PhotoViewer, { type Photo } from './PhotoViewer.svelte';
  import { annotations } from '$lib/stores/annotations.svelte';
  import { player } from '$lib/stores/player.svelte';
  import { translucentDragImage } from '$lib/dnd';
  import { trackPlayState, transportGlyph, transportLabel } from '$lib/playback';
  import type { PlaybackContext } from '$lib/queue';
  import { CLOUD } from '$lib/cloudMode';
  import { analyse, fromBoothAnalysis } from '$lib/analysis';
  import { keyProviderLabel, type ResolvedKey } from '$lib/musicalKey';

  interface SourceLink { source: string; external_id: string; external_url: string | null; match_method: string; }
  interface Track {
    id: string;
    title: string;
    /** The track's own artist, which on a compilation differs from the release's. */
    artist?: string | null;
    position: string | null;
    starred_at?: string | null;
    duration_ms: number | null;
    sources: string[];
    canPlay: boolean;
    /** The local file is gone (BOO-263). */
    missing?: boolean;
    /** Resting tempo. Null for the majority of tracks until more BPM sources land. */
    bpm?: ResolvedBpm | null;
    /** rekordbox's key and whether it has a beat grid. Null when rekordbox has never seen the track. */
    rekordbox?: { key: string | null; grid: boolean } | null;
    /** The key shown: Booth's, else rekordbox's, else the file tag's (BOO-143). */
    key?: ResolvedKey | null;
  }
  interface Release {
    id: string;
    title: string;
    artist: string;
    artist_id?: string | null;
    year: number | null;
    thumb_url?: string | null;
    cover_url?: string | null;
    /** Set when the cover was chosen by hand. */
    cover_override?: string | null;
    country?: string | null;
    label?: string | null;
    catno?: string | null;
    format?: string | null;
    vetted_at?: string | null;
  }
  interface Identifier { type: string; value: string; description: string | null; }

  let {
    release,
    sources,
    tracks,
    notes = null,
    identifiers = [],
    addCta = null,
    onTrackSelect,
    onArtistSelect,
    onRecord,
    onVet,
    recordDisabled = false,
    onAddTrack,
    genres = [],
    styles = [],
    genreOrigin = null,
    onSaveTags,
    autoEditTags = false,
    stylesFilter = true,
    onSetCover,
    onRename,
    tappable = true,
    onBpmSaved,
  }: {
    release: Release;
    sources: SourceLink[];
    tracks: Track[];
    notes?: string | null;
    identifiers?: Identifier[];
    addCta?: {
      label: string;
      onClick: () => void;
      kbdHint?: string;
      variant?: 'primary' | 'quiet';
    } | null;
    onTrackSelect?: (trackId: string) => void;
    onArtistSelect?: (artistId: string) => void;
    onRecord?: () => void;
    onVet?: (releaseId: string, next: boolean) => void;
    recordDisabled?: boolean;
    /** Set in a gig: each tracklist row gets a ＋ that sketches the track into Unsorted. */
    onAddTrack?: (trackId: string) => void;
    /** Resolved genres/styles and which source they came from (null = untagged). */
    genres?: string[];
    styles?: string[];
    genreOrigin?: 'manual' | 'discogs' | 'bandcamp' | 'file' | null;
    /** Absent for things that aren't library releases (Discogs search hits). null clears an override. */
    onSaveTags?: (releaseId: string, tags: { genres: string[]; styles: string[] } | null) => void;
    /** Open the tag editor on arrival (the Untagged queue). */
    autoEditTags?: boolean;
    /** Pill clicks filter the library list. Off where there is no list to filter (a playlist's pane). */
    stylesFilter?: boolean;
    /** Set (a file) or clear (null) a hand-picked cover. Absent where covers can't be changed. */
    onSetCover?: (releaseId: string, file: File | null) => void;
    /** Rename a managed release (written into its files). Resolves to the reason when it couldn't be done. Absent where releases can't be renamed. */
    onRename?: (releaseId: string, next: { title: string; artist: string; year: number | null }) => Promise<string | null>;
    /** Empty BPM cells open a tap pad. Off for things that aren't library tracks (Discogs search hits). */
    tappable?: boolean;
    /** After a tapped BPM is saved, so a surface showing the same track elsewhere (a gig sketch) can refresh. */
    onBpmSaved?: (trackId: string, bpm: number) => void;
  } = $props();

  // Renaming is offered on managed releases only: their names live in Booth's
  // own files. TakeoverControl knows which this is and reports it.
  let managed = $state(false);
  let renaming = $state(false);
  let renameProblem = $state<string | null>(null);
  let draft = $state({ title: '', artist: '' });
  $effect(() => {
    release.id;
    renaming = false;
    renameProblem = null;
    managed = false;
  });
  function startRename() {
    draft = { title: release.title, artist: release.artist };
    renameProblem = null;
    renaming = true;
  }
  async function commitRename() {
    const next = { title: draft.title.trim(), artist: draft.artist.trim(), year: release.year ?? null };
    if (!next.title || !next.artist) { renameProblem = 'A release needs a title and an artist.'; return; }
    if (next.title === release.title && next.artist === release.artist) { renaming = false; return; }
    renameProblem = (await onRename?.(release.id, next)) ?? null;
    if (!renameProblem) renaming = false;
  }
  const renameKeys = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') void commitRename();
    if (e.key === 'Escape') renaming = false;
  };

  let coverInput: HTMLInputElement | undefined = $state();
  let coverDropOver = $state(false);

  const ORIGIN_LABEL = { manual: 'set by hand', discogs: 'from discogs', bandcamp: 'from bandcamp', file: 'from file tags' } as const;
  let editingTags = $state(false);
  // Each release opens closed — or open, in the Untagged queue.
  $effect(() => {
    release.id;
    editingTags = untrack(() => autoEditTags && !!onSaveTags);
  });

  // Playing from a tracklist queues the rest of the release. Filtered to
  // playable tracks so `next` can never land on something with no audio.
  const playableTracks = $derived(tracks.filter((t) => t.canPlay));
  const isVetted = $derived(annotations.isVetted(release.id));

  /** The one track whose note editor is open, if any. */
  let editingTrackId = $state<string | null>(null);
  /**
   * Which note was open when the current press began. Pressing the row blurs
   * the note input, which commits and closes it before the click lands — so
   * without this, a click meant to close the editor reopened it straight away.
   */
  let noteOpenAtPress: string | null = null;

  // Detail can be reached by deep link with no list page behind it, so the
  // tracklist payload is its own hydration source for the star state.
  //
  // Depend on the payload and nothing else. `seed()` reads the annotation Sets
  // to diff against, so without `untrack` this effect lists its own output as
  // a dependency: an optimistic star retriggers it, the stale payload (whose
  // starred_at is still null) is re-applied, and the toggle silently reverts —
  // the star only appears after a reload. The list path has never had this bug
  // because the controller hydrates from `loadList`, outside any effect.
  $effect(() => {
    const payloadTracks = tracks;
    const payloadRelease = release;
    untrack(() => {
      annotations.hydrateTracks(payloadTracks);
      annotations.hydrateNotes(payloadTracks);
      annotations.hydrateReleases([payloadRelease]);
    });
  });
  /** The one track whose tap pad is open, and tempi tapped since the payload loaded. */
  let tappingTrackId = $state<string | null>(null);
  let tapped = $state<Record<string, number>>({});
  $effect(() => {
    release.id;
    untrack(() => { tappingTrackId = null; tapped = {}; });
  });
  const bpmOf = (t: Track): ResolvedBpm | null =>
    tapped[t.id] != null ? { value: tapped[t.id], provider: 'tapped' } : (t.bpm ?? null);

  /**
   * Shown when this record's tracks carry tempi, or when an empty cell is the
   * way in to tapping one. Most records you'd sequence from vinyl have no
   * audio to analyse, so that blank is the case worth a column.
   */
  const anyBpm = $derived(tappable || tracks.some((t) => t.bpm != null));
  /**
   * The key (Booth's, else rekordbox's, else the file tag's) and whether
   * rekordbox has a grid. The cell is also the way into the track's detail,
   * whose breadcrumb comes back here. Shown when any track has either.
   */
  const anyRekordbox = $derived(tracks.some((t) => t.rekordbox || t.key));
  const trackGrid = $derived(
    ['var(--star-col)', '22px', 'minmax(0, 1fr)', anyRekordbox ? '34px' : null, anyBpm ? '40px' : null, '44px', onAddTrack ? '24px' : null].filter(Boolean).join(' '),
  );

  const releaseCtx = $derived({
    kind: 'release',
    releaseId: release.id,
    ids: playableTracks.map((t) => t.id),
  } as PlaybackContext);
  const releaseSeed = $derived(
    playableTracks.map((t) => ({
      trackId: t.id,
      title: t.title,
      artist: release.artist,
      thumbUrl: release.thumb_url,
      releaseId: release.id,
    })),
  );

  const hasDiscogs = $derived(sources.some((s) => s.source === 'discogs'));
  const hasIdentifyingInfo = $derived(!!notes || identifiers.length > 0);
  const discogsUrl = $derived(
    sources.find((s) => s.source === 'discogs')?.external_url ?? null,
  );

  // A compilation's tracks each have their own artist; name it on the row
  // when it isn't the release's, so a various-artists release doesn't read
  // as if every track were by the label or "Various".
  function trackArtistIfDifferent(t: Track): string | null {
    const a = t.artist?.trim();
    if (!a) return null;
    return a.toLocaleLowerCase() === release.artist.trim().toLocaleLowerCase() ? null : a;
  }

  function durationLabel(ms: number | null): string {
    if (!ms) return '—';
    const s = Math.round(ms / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  const sourcesById = $derived(new Map(sources.map((s) => [s.source, s])));

  interface ReleaseVideo { url: string; title: string; youtubeId: string | null; }
  let videos = $state<ReleaseVideo[]>([]);
  let photos = $state<Photo[]>([]);
  /** Photo open in the viewer, or null. */
  let photoIndex = $state<number | null>(null);
  let videosLoading = $state(false);
  let videosError = $state(false);
  /** Booth Cloud without its own Discogs token: Discogs needs the Mac, so there are none to show. */
  let videosNeedMac = $state(false);

  // Lazy-load Discogs photos and videos when a release with a Discogs link is
  // shown. One request: both come from the same Discogs release response.
  $effect(() => {
    const rid = release.id;
    const hasDiscogs = sources.some((s) => s.source === 'discogs');
    videos = [];
    photos = [];
    photoIndex = null;
    videosError = false;
    videosNeedMac = false;
    videosLoading = false;
    if (!hasDiscogs) return;

    let cancelled = false;
    videosLoading = true;
    // Loaded in the background, not asked for: a "needs your Mac" answer shows here, not as a toast.
    fetch(`/api/sources/discogs/releases/${rid}/media`, { headers: { [BACKGROUND_HEADER]: '1' } })
      .then(async (r) => {
        if (r.status === 409 && (await r.clone().json().catch(() => null))?.error === 'needs_mac') return null;
        return r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`));
      })
      .then((data) => {
        if (cancelled) return;
        if (!data) { videosNeedMac = true; return; }
        videos = data.videos ?? [];
        photos = data.images ?? [];
      })
      .catch(() => { if (!cancelled) videosError = true; })
      .finally(() => { if (!cancelled) videosLoading = false; });
    return () => { cancelled = true; };
  });
</script>

<div class="detail">
  {#if release.artist_id}
    <button class="breadcrumb" onclick={() => onArtistSelect?.(release.artist_id!)}>
      ← {release.artist}
    </button>
  {/if}
  {#if onSetCover}
    <!-- Click or drop an image to set the cover by hand; it survives syncs. -->
    <button
      class="cover-btn"
      class:drop-over={coverDropOver}
      title={release.cover_url ? 'Replace the cover' : 'Add a cover'}
      onclick={() => coverInput?.click()}
      ondragover={(e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); coverDropOver = true; } }}
      ondragleave={() => (coverDropOver = false)}
      ondrop={(e) => { e.preventDefault(); coverDropOver = false; const f = e.dataTransfer?.files?.[0]; if (f) onSetCover(release.id, f); }}
    >
      {#if release.cover_url}
        <img class="cover" src={release.cover_url} alt="{release.title} cover" loading="lazy">
      {:else}
        <div class="cover empty-cover"><span>Add a cover</span></div>
      {/if}
      <span class="cover-edit">{release.cover_url ? 'Change cover' : ''}</span>
    </button>
    <input class="cover-file" type="file" accept="image/png,image/jpeg,image/webp" bind:this={coverInput}
      onchange={(e) => { const f = e.currentTarget.files?.[0]; if (f) onSetCover(release.id, f); e.currentTarget.value = ''; }} />
    {#if release.cover_override}
      <button class="cover-reset" onclick={() => onSetCover(release.id, null)}>Remove custom cover</button>
    {/if}
  {:else if release.cover_url}
    <img class="cover" src={release.cover_url} alt="{release.title} cover" loading="lazy">
  {:else}
    <div class="cover"></div>
  {/if}
  <!-- A lone Discogs photo is the cover already shown above; the strip is for
       the rest (back sleeve, labels, inserts). -->
  {#if photos.length > 1}
    <div class="photos" aria-label="Discogs photos">
      {#each photos as p, i (p.url)}
        <button class="photo-thumb" onclick={() => (photoIndex = i)} title="Photo {i + 1} of {photos.length}">
          <img src={p.thumb} alt="{release.title} photo {i + 1}" loading="lazy">
        </button>
      {/each}
    </div>
  {/if}
  <PhotoViewer {photos} bind:index={photoIndex} title={release.title} />
  <div class="release-header">
    <div class="title-row">
      {#if renaming}
        <!-- svelte-ignore a11y_autofocus -->
        <input class="title title-input" bind:value={draft.title} autofocus aria-label="Release title" onkeydown={renameKeys} />
      {:else if onRename && managed}
        <button type="button" class="title title-edit" title="Rename (written into its files)" onclick={startRename}>{release.title}</button>
      {:else if onRename}
        <div class="title" title="Let Booth manage this release to rename it">{release.title}</div>
      {:else}
        <div class="title">{release.title}</div>
      {/if}
      <!-- Inline with the title rather than stacked under the header: which
           sources contribute is an attribute of the release, and it reads as
           one fact alongside the name instead of a separate block. -->
      <SourceGrid present={sources.map((src) => src.source)} />
    </div>
    {#if renaming}
      <input class="artist artist-input" bind:value={draft.artist} aria-label="Release artist" onkeydown={renameKeys} />
      <div class="rename-actions">
        <button type="button" class="rename-save" onclick={() => void commitRename()}>Rename</button>
        <button type="button" class="rename-cancel" onclick={() => (renaming = false)}>cancel</button>
        <span class="rename-note">Written into its files; they stay where they are.</span>
      </div>
      {#if renameProblem}<div class="rename-problem">{renameProblem}</div>{/if}
    {:else}
      <div class="artist">{release.artist}{release.year ? ` · ${release.year}` : ''}</div>
    {/if}
    <!-- Taking over files, renaming and covers need the Mac's files; the cloud has none. -->
    {#if !CLOUD}<TakeoverControl releaseId={release.id} onState={(st) => (managed = st.owned > 0 && st.inPlace === 0)} />{/if}
    {#if release.label || release.catno || release.country || release.format}
      <div class="release-meta">
        {[
          [release.label, release.catno].filter(Boolean).join(' – '),
          release.country,
          release.format,
        ].filter(Boolean).join(' · ')}
      </div>
    {/if}
    {#if onSaveTags}
      <div class="genre-block">
        <div class="genre-line">
          {#if genres.length}
            <span class="genre-names">{genres.map(display).join(' · ')}</span>
            {#if genreOrigin}<span class="genre-origin">{ORIGIN_LABEL[genreOrigin]}</span>{/if}
          {:else}
            <span class="untagged">untagged</span>
          {/if}
          {#if !editingTags}
            <button type="button" class="edit-tags-btn" onclick={() => (editingTags = true)}>edit tags<span class="kbd-hint quiet">g</span></button>
          {/if}
        </div>
        {#if styles.length && !editingTags}
          <div class="genre-styles">
            {#each styles as st (st)}<StylePill style={st} onclick={stylesFilter ? (x) => explorerState.toggleStyle(x) : undefined} />{/each}
          </div>
        {/if}
        {#if editingTags}
          {#key release.id}
            <TagEditor
              {genres}
              {styles}
              canRevert={genreOrigin === 'manual'}
              onSave={(tags) => { editingTags = false; onSaveTags(release.id, tags); }}
              onRevert={() => { editingTags = false; onSaveTags(release.id, null); }}
              onCancel={() => (editingTags = false)}
            />
          {/key}
        {/if}
      </div>
    {/if}
    {#if discogsUrl}
      <a class="discogs-link" href={discogsUrl} target="_blank" rel="noreferrer">View on Discogs ↗</a>
    {/if}
  </div>

  {#if tracks.length > 0}
    <div class="tracklist">
      <div class="tracklist-header">
        Tracks ({tracks.length})
        {#if !CLOUD && tracks.some((t) => t.canPlay && !fromBoothAnalysis(t.bpm?.provider))}
          <button type="button" class="analyse" title="Booth works out BPM, beat grids and waveforms for these tracks" onclick={() => void analyse({ kind: 'release', id: release.id })}>Analyse</button>
        {/if}
      </div>
      {#each tracks as t}
        {@const playState = trackPlayState(t.id, player.nowPlaying?.trackId, player.isPlaying)}
        {@const isLoaded = playState !== 'idle'}
        {@const ownArtist = trackArtistIfDifferent(t)}
        {@const canPlay = !CLOUD && t.canPlay /* the cloud has no music files */}
        <div class="track">
        <button
          class="track-row"
          class:playing={isLoaded}
          style="grid-template-columns: {trackGrid}"
          type="button"
          draggable="true"
          onpointerdown={() => (noteOpenAtPress = editingTrackId)}
          ondragstart={(e) => { e.dataTransfer?.setData('application/x-booth-track', t.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'; if (e.currentTarget instanceof HTMLElement) translucentDragImage(e, e.currentTarget); }}
          onclick={(e) => {
            if (e.detail === 0) { onTrackSelect?.(t.id); return; }
            // A click that started on a control inside the row belongs to that
            // control, not to the row. The children already call
            // stopPropagation(), but that is not enough: Svelte 5 delegates
            // `click` to the root and the row's handler can run before the
            // child's, so on a real mouse click the transport and star were
            // being swallowed and the note editor opened instead. (Synthetic
            // dispatchEvent bubbles natively and hid this in testing.)
            const origin = e.target as HTMLElement | null;
            if (origin?.closest('.index.playable, .star, .add-to-gig, .tap-bpm, .track-key.opens')) return;
            const wasOpen = noteOpenAtPress === t.id;
            noteOpenAtPress = null;
            if (wasOpen) { editingTrackId = null; return; }
            // Real click opens the note editor. Double-click-to-play is gone —
            // the transport in the index cell covers playback, which frees this
            // gesture without the click/dblclick race a delayed handler needs.
            e.stopPropagation();
            editingTrackId = t.id;
          }}
        >
          <StarButton trackId={t.id} />
          <!-- Index and transport share one cell. The number is the resting
               state; the transport takes over on hover and stays put while the
               track is playing or paused, so a loaded track is identifiable
               without hovering. Both sit in the same grid cell, so the swap
               costs no layout shift. -->
          <!-- The cell is the control, not the glyph inside it. The number and
               the transport are stacked in one grid area, and `opacity: 0` does
               not remove an element from hit-testing — so clicks aimed at the
               ▶ were landing on the hidden number, which has no handler, and
               falling through to the row. Making the cell the target also turns
               a 10×15px hit area into the full cell. -->
          <span
            class="index"
            class:loaded={isLoaded}
            class:playable={canPlay}
            role={canPlay ? 'button' : undefined}
            tabindex="-1"
            aria-label={canPlay ? transportLabel(playState, t.title) : undefined}
            onclick={canPlay
              ? (e) => {
                  e.stopPropagation();
                  if (playState === 'playing') player.pause();
                  else if (playState === 'paused') player.resume();
                  else player.playFrom(releaseCtx, t.id, { trackId: t.id, title: t.title, artist: t.artist || release.artist, thumbUrl: release.thumb_url, releaseId: release.id, bpm: t.bpm ?? null }, releaseSeed);
                }
              : undefined}
            onkeydown={canPlay
              ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.currentTarget.click(); } }
              : undefined}
            ondblclick={(e) => e.stopPropagation()}
          >
            <span class="idx-num">{t.position ?? ''}</span>
            {#if canPlay}
              <span class="idx-transport">{transportGlyph(playState)}</span>
            {/if}
          </span>
          <span class="track-title" title={ownArtist ? `${t.title} — ${ownArtist}` : t.title}><span class="title-text">{t.title}{#if ownArtist}<span class="track-artist">{` — ${ownArtist}`}</span>{/if}</span>{#if t.missing}<MissingMark trackId={t.id} />{/if}</span>
          {#if anyRekordbox}
            {@const rb = t.rekordbox}
            {@const k = t.key}
            {@const keyTitle = [k ? `key ${k.key}, ${keyProviderLabel(k.provider)}` : null, rb?.grid ? 'rekordbox beat grid' : null].filter(Boolean).join(' · ')}
            {#if (rb || k) && onTrackSelect}
              <span
                class="track-key opens"
                role="button"
                tabindex="-1"
                aria-label="Open {t.title}'s detail"
                title="{keyTitle} — open the track"
                onclick={(e) => { e.stopPropagation(); onTrackSelect(t.id); }}
                onkeydown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onTrackSelect(t.id); } }}
              >{k?.key ?? ''}{#if rb?.grid}<span class="grid-mark" aria-hidden="true"></span>{/if}</span>
            {:else if rb || k}
              <span class="track-key" title={keyTitle}>{k?.key ?? ''}{#if rb?.grid}<span class="grid-mark" aria-hidden="true"></span>{/if}</span>
            {:else}
              <span class="track-key"></span>
            {/if}
          {/if}
          {#if anyBpm}
            {@const bpm = bpmOf(t)}
            <!-- A tapped value stays a way back into the pad, so a hurried
                 first measurement can be re-tapped. Other sources outrank a
                 tap, so re-tapping over them would change nothing. -->
            {#if bpm && !(tappable && bpm.provider === 'tapped')}
              <span class="track-bpm">{formatBpm(bpm.value)}</span>
            {:else if tappable}
              <span
                class="track-bpm tap-bpm"
                class:has-value={!!bpm}
                class:open={tappingTrackId === t.id}
                role="button"
                tabindex="-1"
                aria-label="Tap the tempo of {t.title}"
                title={bpm ? 'Tapped — click to re-tap' : 'Tap along to measure the BPM'}
                onclick={(e) => { e.stopPropagation(); tappingTrackId = tappingTrackId === t.id ? null : t.id; }}
                onkeydown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); tappingTrackId = tappingTrackId === t.id ? null : t.id; } }}
              >{bpm ? formatBpm(bpm.value) : 'tap'}</span>
            {:else}
              <span class="track-bpm"></span>
            {/if}
          {/if}
          <span class="track-dur">{durationLabel(t.duration_ms)}</span>
          {#if onAddTrack}
            <span
              class="add-to-gig"
              role="button"
              tabindex="-1"
              aria-label="Add {t.title} to the sketch"
              title="Add to Unsorted (or drag onto a section)"
              onclick={(e) => { e.stopPropagation(); onAddTrack(t.id); }}
              onkeydown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onAddTrack(t.id); } }}
            >＋</span>
          {/if}
        </button>
        {#if tappingTrackId === t.id}
          <div class="tap-inline">
            <TapTempo
              trackId={t.id}
              current={bpmOf(t)?.value ?? null}
              autofocus
              onSaved={(value) => {
                tapped[t.id] = value;
                tappingTrackId = null;
                onBpmSaved?.(t.id, value);
              }}
            />
          </div>
        {/if}
        <TrackNote
          trackId={t.id}
          editing={editingTrackId === t.id}
          onRequestEdit={() => (editingTrackId = t.id)}
          onDone={() => (editingTrackId = null)}
        />
        </div>
      {/each}
    </div>
  {/if}

  {#if addCta}
    <div class="cta-row">
      {#if addCta.variant === 'quiet'}
        <button class="cta-btn remove-btn" onclick={addCta.onClick}>
          {addCta.label}
          {#if addCta.kbdHint}<span class="kbd-hint quiet">{addCta.kbdHint}</span>{/if}
        </button>
      {:else}
        <button class="cta-btn add-btn" onclick={addCta.onClick}>
          {addCta.label}
          {#if addCta.kbdHint}<span class="kbd-hint">{addCta.kbdHint}</span>{/if}
        </button>
      {/if}
    </div>
  {/if}

  {#if onVet}
    <div class="cta-row vet-row">
      {#if isVetted}
        <button class="cta-btn vet-btn done" onclick={() => onVet?.(release.id, false)}>
          Vetted ✓<span class="kbd-hint quiet">undo</span>
        </button>
      {:else}
        <button class="cta-btn vet-btn" onclick={() => onVet?.(release.id, true)}>
          Mark vetted<span class="kbd-hint">v</span>
        </button>
      {/if}
    </div>
  {/if}

  {#if hasIdentifyingInfo}
    <div class="identify">
      {#if identifiers.length > 0}
        <div class="identify-header">Barcode & identifiers</div>
        <dl class="identifiers">
          {#each identifiers as id}
            <div class="identifier">
              <dt>{id.type}</dt>
              <dd>
                <span class="id-value">{id.value}</span>
                {#if id.description}<span class="id-desc">{id.description}</span>{/if}
              </dd>
            </div>
          {/each}
        </dl>
      {/if}
      {#if notes}
        <div class="identify-header notes-header">Notes</div>
        <div class="notes">{notes}</div>
      {/if}
    </div>
  {/if}

  {#if hasDiscogs && onRecord}
    <div class="cta-row">
      <button
        class="record-cta"
        onclick={onRecord}
        disabled={recordDisabled}
        title={recordDisabled ? 'Finish the current recording first' : undefined}
      >⏺ Record from vinyl</button>
    </div>
  {/if}

  {#if sourcesById.has('discogs')}
    <div class="videos">
      <div class="videos-header">
        Videos{#if videos.length}<span class="videos-count"> ({videos.length})</span>{/if}
      </div>
      {#if videosLoading}
        <div class="videos-note">Loading…</div>
      {:else if videosNeedMac}
        <div class="videos-note">Photos and videos aren’t available on Booth Cloud.</div>
      {:else if videosError}
        <div class="videos-note">Couldn’t load videos.</div>
      {:else if videos.length === 0}
        <div class="videos-note">No videos on this release.</div>
      {:else}
        {#each videos as v (v.url)}
          <div class="video">
            {#if v.youtubeId}
              <iframe
                class="video-embed"
                src={`https://www.youtube-nocookie.com/embed/${v.youtubeId}`}
                title={v.title}
                loading="lazy"
                referrerpolicy="strict-origin-when-cross-origin"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowfullscreen
              ></iframe>
              <div class="video-title">{v.title}</div>
            {:else}
              <a class="video-link" href={v.url} target="_blank" rel="noopener noreferrer">{v.title} ↗</a>
            {/if}
          </div>
        {/each}
      {/if}
    </div>
  {/if}

</div>

<style>
  .title-row {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }
  /* Title takes the slack so the source dots sit on the trailing edge rather
     than trailing the title. min-width:0 lets a long title ellipsize instead
     of pushing the dots out of the pane. */
  .title-row .title { flex: 1 1 auto; min-width: 0; }
  .genre-block { margin-top: 8px; font-size: 12px; }
  .genre-line { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .genre-names { color: var(--text); }
  .genre-origin { color: var(--text-subtle); font-size: 11px; }
  .untagged { color: var(--accent); }
  .edit-tags-btn {
    margin-left: auto; background: transparent; border: 0; padding: 0;
    color: var(--text-subtle); font: inherit; font-size: 11px; cursor: pointer;
    display: inline-flex; gap: 6px; align-items: baseline;
  }
  .edit-tags-btn:hover { color: var(--text); }
  .genre-styles { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
  .title-row > :global(:not(.title)) { flex: 0 0 auto; }

  .vet-row { margin-top: 6px; }
  .vet-btn {
    background: transparent;
    border: 1px solid var(--border-strong);
    color: var(--text-muted);
  }
  .vet-btn:hover { color: var(--text); border-color: var(--text-subtle); }
  /* Toggling back is deliberate: mis-vetting must be undoable without a
     database edit. */
  .vet-btn.done { color: var(--text-muted); border-color: var(--border); }

  .detail { padding: 18px 20px 24px; overflow-y: auto; height: 100%; }
  .breadcrumb {
    background: transparent; border: 0; color: var(--text-muted);
    padding: 0 0 8px;
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
    display: block;
  }
  .breadcrumb:hover { color: var(--text); }
  .cover-btn {
    position: relative; display: block; width: 100%; padding: 0; border: 0;
    background: none; cursor: pointer; text-align: left;
  }
  .cover-btn.drop-over .cover { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cover-edit {
    position: absolute; right: 8px; bottom: 8px; padding: 2px 8px; border-radius: 4px;
    background: rgb(0 0 0 / 0.6); color: var(--text); font-size: 11px; opacity: 0; transition: opacity 0.15s;
  }
  .cover-edit:empty { display: none; }
  .cover-btn:hover .cover-edit { opacity: 1; }
  .empty-cover { display: flex; align-items: center; justify-content: center; color: var(--text-subtle); font-size: 12px; }
  .cover-btn:hover .empty-cover { color: var(--text); border-color: var(--text-subtle); }
  .cover-file { display: none; }
  /* The cover's own bottom margin would sit inside the button and cover the
     link below it, so the spacing moves outside. */
  .cover-btn .cover { margin-bottom: 0; }
  .cover-btn { margin-bottom: 14px; }
  .cover-btn:has(+ .cover-file + .cover-reset) { margin-bottom: 6px; }
  .cover-reset {
    display: block; margin: 0 0 12px; padding: 0; border: 0; background: none;
    color: var(--text-subtle); font: inherit; font-size: 11px; text-decoration: underline; cursor: pointer;
  }
  .cover-reset:hover { color: var(--text); }
  .cover {
    width: 100%;
    aspect-ratio: 1;
    border-radius: 4px;
    margin-bottom: 14px;
    background: var(--bg-raised);
    border: 1px solid var(--border);
  }
  img.cover {
    object-fit: cover;
    display: block;
  }
  div.cover {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-subtle);
    font-size: 11px;
  }
  .title {
    font-size: 15px;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 2px;
    line-height: 1.3;
  }
  .release-header { margin-bottom: 14px; }
  .title-edit {
    background: none; border: 0; padding: 0; text-align: left; font-family: inherit;
    cursor: text; border-bottom: 1px dashed transparent;
  }
  .title-edit:hover { border-bottom-color: var(--text-subtle); }
  .title-input, .artist-input {
    width: 100%; background: var(--bg-input); border: 1px solid var(--accent-border, var(--accent));
    border-radius: 4px; padding: 1px 6px; font-family: inherit; outline: none; color: var(--text);
  }
  .artist-input { font-size: 12px; margin-top: 4px; }
  .rename-actions { display: flex; gap: 8px; align-items: baseline; margin-top: 6px; font-size: 12px; flex-wrap: wrap; }
  .rename-save { font: inherit; font-size: 12px; cursor: pointer; border-radius: var(--radius); padding: 2px 8px; background: var(--bg-input); border: 1px solid var(--accent); color: var(--accent); }
  .rename-cancel { background: none; border: 0; padding: 0; color: var(--text-subtle); cursor: pointer; font: inherit; text-decoration: underline; }
  .rename-note { color: var(--text-subtle); font-size: 11px; }
  .rename-problem { color: var(--danger); font-size: 12px; margin-top: 4px; }
  .artist {
    color: var(--text-muted);
    font-size: 13px;
    margin-bottom: 4px;
  }
  .release-meta {
    font-size: 12px;
    color: var(--text-subtle);
    line-height: 1.4;
  }
  .discogs-link {
    display: inline-block;
    margin-top: 6px;
    font-size: 12px;
    color: var(--accent);
    text-decoration: none;
  }
  .discogs-link:hover { text-decoration: underline; }

  .cta-row { margin-bottom: 16px; }
  .record-cta {
    width: 100%;
    padding: 7px 12px;
    border-radius: 4px;
    font-size: 13px;
    font-family: inherit;
    font-weight: 500;
    cursor: pointer;
    background: none;
    border: 1px solid #c0392b;
    color: #c0392b;
  }
  .record-cta:hover:not(:disabled) { background: #c0392b22; }
  .record-cta:disabled {
    opacity: 0.4;
    cursor: not-allowed;
    border-color: var(--border-strong);
    color: var(--text-muted);
  }
  .cta-btn {
    width: 100%;
    padding: 7px 12px;
    border-radius: 4px;
    font-size: 13px;
    font-family: inherit;
    font-weight: 500;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .add-btn {
    background: var(--accent);
    border: 1px solid var(--accent);
    color: #fff;
  }
  .add-btn:hover { background: var(--accent-strong); }
  .remove-btn {
    background: transparent;
    border: 1px solid var(--border-strong);
    color: var(--text-muted);
    font-weight: 400;
  }
  .remove-btn:hover {
    border-color: var(--text-muted);
    color: var(--text);
  }
  .kbd-hint {
    font-size: 11px;
    color: rgba(255, 255, 255, 0.7);
    font-family: var(--font-mono);
    border: 1px solid rgba(255, 255, 255, 0.3);
    border-radius: 2px;
    padding: 0 4px;
    margin-left: 4px;
  }
  .kbd-hint.quiet {
    color: var(--text-subtle);
    border-color: var(--border-strong);
  }

  .tracklist {
    margin-top: 18px;
    margin-bottom: 18px;
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  .tracklist-header .analyse {
    float: right;
    background: none;
    border: 0;
    padding: 0;
    font: inherit;
    color: var(--text-subtle);
    cursor: pointer;
  }
  .tracklist-header .analyse:hover { color: var(--text); }
  .tracklist-header {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-subtle);
    font-weight: 600;
    margin-bottom: 6px;
  }
  .track-row {
    display: grid;
    gap: 8px;
    padding: 4px 0;
    align-items: center;
    background: transparent;
    border: 0;
    width: 100%;
    text-align: left;
    cursor: pointer;
    color: inherit;
    font-family: inherit;
    font-size: 12px;
  }
  .track { padding: 1px 0; }
  .track:has(:global(.note-input)) { padding-bottom: 4px; }
  .track-row:hover { background: var(--bg-row-hover); }

  /* Index and transport occupy the same grid cell so swapping them shifts
     nothing. The number rests; the transport takes over on hover, and holds
     its place while loaded so a playing or paused track stays identifiable
     with the pointer elsewhere. */
  /* The star's own horizontal padding was landing on the left of the index and
     nowhere on its right, so the number sat 4px off-centre between the two.
     Zero side padding here makes the button box equal its glyph, which leaves
     the index's own centring symmetric. */
  .track-row :global(button.star) { padding: 2px 0; }
  /* The star's column. On touch the star grows to a 44px target (StarButton),
     so the column grows with it; in a 14px column the box overflowed under the
     track number, and a tap on the star landed on the number (BOO-136). */
  .track-row { --star-col: 14px; }
  @media (max-width: 768px) {
    .track-row { --star-col: 44px; }
  }

  .index {
    display: grid;
    place-items: center;
    font-size: 11px;
  }
  /* Purely visual: the cell handles the click, so these must not be hit
     targets competing with each other inside it. */
  .idx-num, .idx-transport {
    grid-area: 1 / 1;
    pointer-events: none;
    user-select: none;
    transition: opacity 0.1s;
  }
  .idx-num {
    color: var(--text-subtle);
    font-family: var(--font-mono);
  }
  .index.playable { cursor: pointer; }
  .add-to-gig { color: var(--text-subtle); text-align: center; cursor: pointer; }
  .add-to-gig:hover { color: var(--accent); }
  .idx-transport {
    color: var(--text-muted);
    font-size: 12px;
    cursor: pointer;
    opacity: 0;
  }
  .track-row:hover .idx-transport,
  .idx-transport:focus-visible,
  .index.loaded .idx-transport { opacity: 1; }
  .track-row:hover .idx-num,
  .index.loaded .idx-num { opacity: 0; }
  .index.loaded .idx-transport { color: var(--accent); }
  .index.playable:hover .idx-transport { color: var(--accent-strong); }

  .track-title {
    color: var(--text);
    display: flex; align-items: center;
    min-width: 0;
  }
  .title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .track-artist { color: var(--text-muted); }
  .track-dur {
    color: var(--text-subtle);
    font-family: var(--font-mono);
    font-size: 11px;
    text-align: right;
  }
  .track-bpm {
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    text-align: right;
  }
  .track-row.playing .track-title { color: var(--accent); }
  .track-key {
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 11px;
    text-align: right;
    white-space: nowrap;
  }
  .track-key.opens { cursor: pointer; }
  .track-key.opens:hover { color: var(--accent); }
  /* A grid is a yes/no, so it gets a dot rather than a word: present on most
     rekordbox tracks, and the track's own pane spells it out. */
  .grid-mark {
    display: inline-block;
    width: 3px; height: 3px;
    margin-left: 3px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.6;
    vertical-align: middle;
  }
  /* Resting state is near-invisible so a column of blanks doesn't shout; the
     row hover is what says it's there. */
  .tap-bpm { color: var(--text-subtle); cursor: pointer; opacity: 0.35; font-size: 10px; }
  .tap-bpm.has-value { color: var(--text-muted); opacity: 1; font-size: 11px; }
  .track-row:hover .tap-bpm { opacity: 1; }
  .tap-bpm:hover, .tap-bpm.open { color: var(--accent); opacity: 1; }
  .tap-inline { padding: 4px 0 0 44px; }

  .identify {
    margin-top: 18px;
    margin-bottom: 18px;
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  .identify-header {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-subtle);
    font-weight: 600;
    margin-bottom: 8px;
  }
  .identify-header.notes-header { margin-top: 14px; }
  .identifiers { margin: 0; }
  .identifier {
    display: grid;
    grid-template-columns: 120px 1fr;
    gap: 10px;
    padding: 3px 0;
    align-items: baseline;
  }
  .identifier dt {
    font-size: 11px;
    color: var(--text-subtle);
    line-height: 1.4;
  }
  .identifier dd {
    margin: 0;
    font-size: 12px;
    line-height: 1.4;
  }
  .id-value {
    font-family: var(--font-mono);
    color: var(--text);
    word-break: break-word;
  }
  .id-desc {
    color: var(--text-subtle);
    margin-left: 6px;
  }
  .notes {
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-muted);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .photos {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(48px, 1fr));
    gap: 6px;
    margin: -6px 0 14px;
  }
  .photo-thumb {
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: var(--bg-raised);
    aspect-ratio: 1;
    overflow: hidden;
    cursor: zoom-in;
  }
  .photo-thumb:hover { border-color: var(--text-subtle); }
  .photo-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .videos {
    margin-top: 18px;
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  .videos-header {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-subtle);
    font-weight: 600;
    margin-bottom: 10px;
  }
  .videos-count { color: var(--text-subtle); }
  .videos-note {
    font-size: 12px;
    color: var(--text-subtle);
    padding: 2px 0 6px;
  }
  .video { margin-bottom: 14px; }
  .video-embed {
    width: 100%;
    aspect-ratio: 16 / 9;
    border: 0;
    border-radius: 4px;
    display: block;
    background: var(--bg-raised);
  }
  .video-title {
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 4px;
    line-height: 1.3;
  }
  .video-link {
    font-size: 12px;
    color: var(--accent);
    text-decoration: none;
  }
  .video-link:hover { text-decoration: underline; }
</style>
