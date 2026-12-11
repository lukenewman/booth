<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { toast } from '$lib/stores/toast.svelte';
  import { player } from '$lib/stores/player.svelte';
  import { attentionFocus } from '$lib/stores/attentionFocus.svelte';
  import { tick } from 'svelte';

  type Kind = 'missing' | 'duplicate' | 'unsupported' | 'takeover';
  interface FFile {
    fileId: string; path: string; present: boolean;
    track: { id: string; title: string; artist: string; album: string | null } | null;
    starred: boolean; note: string | null; playlists: string[]; alsoIn: string[];
    release: { id: string; title: string; artist: string; year: number | null; label: string | null; thumbUrl: string | null } | null;
    position: string | null;
    audio: { format: string; durationMs: number | null; kbps: number | null; size: number | null };
  }
  interface Finding { id: string; kind: Kind; raisedAt: string; files: FFile[]; detail: string | null; left: boolean; canLocate: boolean }

  let { onChanged, openReleaseId = null, onOpenRelease }: {
    onChanged?: () => void;
    /** The release shown in the detail pane, to mark which copy it belongs to. */
    openReleaseId?: string | null;
    onOpenRelease?: (releaseId: string) => void;
  } = $props();

  let findings = $state<Finding[]>([]);
  /** Missing files the user kept without their files (BOO-262): folded away, still fixable. */
  let left = $state<Finding[]>([]);
  let leftOpen = $state(false);
  /** The finding a "Missing" mark brought us to, lit up for a moment. */
  let focused = $state<string | null>(null);
  let loaded = $state(false);
  /** Findings with a settle in flight; each stays dimmed until its own request finishes. */
  const busy = new SvelteSet<string>();
  /** The destructive action waiting for a second click: finding id + action. */
  let confirming = $state<{ id: string; type: 'keep_one' | 'forget'; fileId?: string } | null>(null);
  /** A located file whose audio isn't what Booth had, waiting for "use it anyway". */
  let different = $state<{ id: string; path: string; message: string } | null>(null);
  let confirmingBulk = $state<string | null>(null);

  /**
   * A duplicate whose copies are each on a different release is usually on
   * purpose: the same recording on an album and a compilation. Anything else
   * (two files on one release, or no release to tell by) is worth a look.
   */
  function onDifferentReleases(f: Finding): boolean {
    const keys = f.files.map((x) => x.release?.id ?? (x.track?.album ? `album:${x.track.album.toLowerCase()}` : null));
    return keys.every((k) => k !== null) && new Set(keys).size === keys.length;
  }

  interface Group { key: string; kind: Kind; title: string; detail: string; bulk: string; match?: (f: Finding) => boolean }
  const GROUPS: Group[] = [
    { key: 'missing', kind: 'missing', title: 'Missing files', detail: 'Music.app lists these, but the file isn’t on disk. If you moved a file, locate it. Otherwise keep the track without its file (it stays in playlists but won’t play), or remove it from the library.', bulk: 'Keep all without their files' },
    { key: 'duplicate-look', kind: 'duplicate', match: (f) => !onDifferentReleases(f), title: 'Duplicates to look at', detail: 'The same audio in more than one file, on one release or with no release to tell them apart. Play them to compare.', bulk: 'Keep all copies' },
    { key: 'duplicate-releases', kind: 'duplicate', match: onDifferentReleases, title: 'Same recording, different releases', detail: 'Usually on purpose: a track on its album and on a compilation or sampler. Keeping all is normal.', bulk: 'Keep all of these' },
    { key: 'unsupported', kind: 'unsupported', title: 'Unsupported files', detail: 'Booth can’t read these files’ tags. They stay listed in their source.', bulk: 'Acknowledge all' },
    { key: 'takeover', kind: 'takeover', title: 'Couldn’t copy into Booth', detail: 'Booth left these releases linked, exactly as they were. Letting Booth manage one again after fixing the reason clears it.', bulk: 'Acknowledge all' },
  ];
  const groups = $derived(
    GROUPS.map((g) => ({ ...g, items: findings.filter((f) => f.kind === g.kind && (!g.match || g.match(f))) })).filter((g) => g.items.length),
  );

  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    const res = await fetch('/api/attention');
    const next = (await res.json()) as { findings: Finding[]; left?: Finding[] };
    if (seq !== loadSeq) return; // a newer load already landed; don't bring back settled rows
    findings = next.findings;
    left = next.left ?? [];
    loaded = true;
  }
  onMount(load);

  // A "Missing" mark sends us here for one track: open at its file.
  $effect(() => {
    const trackId = attentionFocus.trackId;
    if (!trackId || !loaded) return;
    attentionFocus.trackId = null;
    const has = (f: Finding) => f.kind === 'missing' && f.files.some((x) => x.track?.id === trackId);
    const hit = findings.find(has) ?? left.find(has);
    if (!hit) return;
    if (hit.left) leftOpen = true;
    focused = hit.id;
    tick().then(() => document.getElementById(`finding-${hit.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    setTimeout(() => { if (focused === hit.id) focused = null; }, 2500);
  });

  /** Point Booth at a missing file: the Mac's chooser, unless `path` was already picked. */
  async function locate(f: Finding, path?: string, anyway = false) {
    busy.add(f.id);
    confirming = null;
    different = null;
    try {
      const res = await fetch(`/api/attention/${f.id}/locate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, anyway }) });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 && body.different) { different = { id: f.id, path: body.path, message: body.error }; return; }
      if (!res.ok) { toast.show(body.error || 'Couldn’t locate that file', { kind: 'error' }); return; }
      if (body.cancelled) return;
      const name = f.files[0]?.track?.title ?? 'The track';
      if (body.music === 'pointed' || body.music === 'unlisted') toast.show(`${name} plays again${body.music === 'pointed' ? '. Music.app now uses that file too' : ''}.`, { kind: 'success' });
      else if (body.music === 'skipped') toast.show(`${name} plays again. This test build left Music.app as it was.`, { kind: 'success' });
      else toast.show(`${name} plays again in Booth. Music.app still has the old place: ${body.music}`, { kind: 'error' });
      await load();
      onChanged?.();
    } finally {
      busy.delete(f.id);
    }
  }

  async function settle(id: string, body: Record<string, unknown>) {
    busy.add(id);
    confirming = null;
    try {
      const res = await fetch(`/api/attention/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) { toast.show((await res.text()) || 'Couldn’t settle that', { kind: 'error' }); return; }
      const { notTrashed } = (await res.json()) as { notTrashed?: string[] };
      if (notTrashed?.length) {
        toast.show(`Couldn’t move ${notTrashed.length === 1 ? fileName(notTrashed[0]) : `${notTrashed.length} files`} to the Trash. ${notTrashed.length === 1 ? 'It’s' : 'They’re'} out of the library but still on disk.`, { kind: 'error' });
      }
      await load();
      onChanged?.();
    } finally {
      busy.delete(id);
    }
  }

  /** Settles exactly the findings shown in the group, not every one of its kind. */
  async function settleAll(kind: Kind, ids: string[]) {
    confirmingBulk = null;
    const res = await fetch('/api/attention/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, ids }) });
    if (!res.ok) { toast.show('Couldn’t settle those', { kind: 'error' }); return; }
    const { settled } = await res.json();
    toast.show(`Settled ${settled}`, { kind: 'success' });
    await load();
    onChanged?.();
  }

  /** What leaves with a track, in words, for the confirmation. */
  function losses(f: FFile): string {
    const parts: string[] = [];
    if (f.starred) parts.push('its star');
    if (f.note) parts.push('its note');
    if (f.playlists.length) parts.push(`its place in ${f.playlists.join(', ')}`);
    return parts.length ? parts.join(', ') : 'nothing you added';
  }
  function sourceName(id: string): string { return id === 'discogs' ? 'Discogs' : id; }
  function fileName(path: string): string { return path.split('/').slice(-3).join('/'); }
  /**
   * Each copy's shown file name split around where the copies differ, so the
   * part that tells them apart (often just " 2" before the extension) stands out.
   */
  function pathParts(f: Finding): Map<string, [string, string, string]> {
    const names = f.files.map((x) => fileName(x.path));
    const out = new Map<string, [string, string, string]>();
    if (f.kind !== 'duplicate' || names.length < 2) {
      f.files.forEach((x, i) => out.set(x.fileId, [names[i], '', '']));
      return out;
    }
    const shortest = Math.min(...names.map((n) => n.length));
    let pre = 0;
    while (pre < shortest && names.every((n) => n[pre] === names[0][pre])) pre++;
    let suf = 0;
    while (suf < shortest - pre && names.every((n) => n[n.length - 1 - suf] === names[0][names[0].length - 1 - suf])) suf++;
    // Names that differ throughout (copies on different releases) would light
    // up end to end, which tells you nothing; mark only a small difference.
    if (pre + suf < shortest * 0.6) {
      f.files.forEach((x, i) => out.set(x.fileId, [names[i], '', '']));
      return out;
    }
    f.files.forEach((x, i) => {
      const n = names[i];
      out.set(x.fileId, [n.slice(0, pre), n.slice(pre, n.length - suf), n.slice(n.length - suf)]);
    });
    return out;
  }
  function clock(ms: number | null): string {
    if (!ms) return '';
    const sec = Math.round(ms / 1000);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = String(sec % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s2}` : `${m}:${s2}`;
  }
  function megabytes(bytes: number | null): string { return bytes ? `${(bytes / 1048576).toFixed(1)} MB` : ''; }

  const streamUrl = (file: FFile) => `/api/stream/file/${encodeURIComponent(file.fileId)}`;
  const isThis = (file: FFile) => player.nowPlaying?.streamUrl === streamUrl(file);
  function togglePlay(file: FFile) {
    if (isThis(file)) { if (player.isPlaying) player.pause(); else player.resume(); return; }
    player.play({
      trackId: file.track?.id ?? file.fileId,
      title: file.track?.title ?? fileName(file.path),
      artist: file.track?.artist ?? '',
      thumbUrl: file.release?.thumbUrl ?? null,
      releaseId: file.release?.id ?? null,
      streamUrl: streamUrl(file),
    });
  }
</script>

<div class="attention">
  {#if loaded && groups.length === 0}
    <div class="empty">Nothing needs attention.</div>
  {/if}
  {#each groups as g (g.key)}
    <section class="group">
      <header>
        <h2>{g.title} <span class="n">{g.items.length}</span></h2>
        {#if confirmingBulk === g.key}
          <span class="confirm">{g.bulk}: {g.items.length} {g.items.length === 1 ? 'item' : 'items'}?
            <button onclick={() => (confirmingBulk = null)}>Cancel</button>
            <button class="primary" onclick={() => settleAll(g.kind, g.items.map((f) => f.id))}>Yes</button></span>
        {:else}
          <button onclick={() => (confirmingBulk = g.key)}>{g.bulk}</button>
        {/if}
      </header>
      <p class="detail">{g.detail}</p>
      {#each g.items as f (f.id)}{@render card(f)}{/each}
    </section>
  {/each}
  {#if left.length}
    <details class="group left" bind:open={leftOpen}>
      <summary><h2>Kept without their files <span class="n">{left.length}</span></h2></summary>
      <p class="detail">Missing files you chose to keep. They stay in playlists but won’t play until you locate them.</p>
      {#each left as f (f.id)}{@render card(f)}{/each}
    </details>
  {/if}
</div>

{#snippet card(f: Finding)}
      {@const keeping = f.kind === 'duplicate' && confirming?.id === f.id ? confirming.fileId : undefined}
      {@const parts = pathParts(f)}
      <div class="finding" id="finding-{f.id}" class:busy={busy.has(f.id)} class:choosing={!!keeping} class:focused={focused === f.id}>
        {#if f.detail}<div class="reason">{f.detail}</div>{/if}
        {#each f.files as file (file.fileId)}
          {@const [pre, diff, post] = parts.get(file.fileId) ?? [fileName(file.path), '', '']}
          <div class="file" class:keep={keeping === file.fileId} class:leave={keeping && keeping !== file.fileId}>
            {#if f.kind === 'duplicate'}
              <button class="art" class:playing={isThis(file) && player.isPlaying} onclick={() => togglePlay(file)}
                aria-label={isThis(file) && player.isPlaying ? 'Pause this copy' : 'Play this copy'} title={isThis(file) && player.isPlaying ? 'Pause' : 'Play this copy'}>
                {#if file.release?.thumbUrl}<img src={file.release.thumbUrl} alt="" loading="lazy">{/if}
                <span class="glyph">{isThis(file) && player.isPlaying ? '⏸' : '▶'}</span>
              </button>
            {/if}
            <div class="what">
              <div class="line">
                {#if file.track}<span class="title">{file.track.title}</span><span class="sub">{file.track.artist}</span>{/if}
                {#if file.starred}<span class="tag">★</span>{/if}
                {#if file.note}<span class="tag" title={file.note}>note</span>{/if}
                {#if file.playlists.length}<span class="tag" title={file.playlists.join(', ')}>{file.playlists.length} playlist{file.playlists.length === 1 ? '' : 's'}</span>{/if}
              </div>
              {#if f.kind === 'duplicate'}
                <div class="line release">
                  {#if file.release}
                    <button class="link" class:open={openReleaseId === file.release.id} onclick={() => onOpenRelease?.(file.release!.id)} title="Show this release">{file.release.title}</button>
                    <span class="sub">{[file.release.artist, file.release.year, file.release.label, file.position ? `track ${file.position}` : null].filter(Boolean).join(' · ')}</span>
                  {:else if file.track?.album}
                    <span class="sub">{file.track.album}</span>
                  {/if}
                </div>
                <div class="facts">
                  {[clock(file.audio.durationMs), file.audio.format, file.audio.kbps ? `${file.audio.kbps} kbps` : '', megabytes(file.audio.size)].filter(Boolean).join(' · ')}
                </div>
              {:else if file.track?.album}
                <div class="line"><span class="sub">{file.track.album}</span></div>
              {/if}
              <div class="path" title={file.path}>{pre}{#if diff}<mark>{diff}</mark>{/if}{post}</div>
            </div>
            {#if f.kind === 'duplicate'}
              {#if keeping === file.fileId}
                <span class="badge keep">Keeping</span>
              {:else if keeping}
                <span class="badge leave">Leaving</span>
              {:else}
                <button class="quiet" onclick={() => (confirming = { id: f.id, type: 'keep_one', fileId: file.fileId })}>Keep only this</button>
              {/if}
            {/if}
          </div>
        {/each}
        {#if keeping}
          <div class="confirm-strip">
            <p>The other {f.files.length === 2 ? 'copy leaves' : 'copies leave'} the library. Stars, notes, tapped BPMs and playlist places move to the one you’re keeping.</p>
            <div class="buttons">
              <button onclick={() => (confirming = null)}>Cancel</button>
              <button class="primary" onclick={() => settle(f.id, { type: 'keep_one', fileId: keeping })}>Keep, leave files on disk</button>
              <button class="danger" onclick={() => settle(f.id, { type: 'keep_one', fileId: keeping, trashOthers: true })}>Keep, move others to Trash</button>
            </div>
          </div>
        {:else if f.kind === 'missing' && confirming?.id === f.id && confirming.type === 'forget'}
          <div class="confirm-strip">
            <p>{#if f.files[0].alsoIn.length}The track stays (it’s also in {f.files[0].alsoIn.map(sourceName).join(', ')}); this only takes the missing file out of the library.{:else}Remove this track from the library? It goes with {losses(f.files[0])}.{/if}</p>
            <div class="buttons">
              <button onclick={() => (confirming = null)}>Cancel</button>
              <button class="danger" onclick={() => settle(f.id, { type: 'forget' })}>Remove</button>
            </div>
          </div>
        {:else if different?.id === f.id}
          <div class="confirm-strip">
            <p>{different.message} Use <span class="picked" title={different.path}>{fileName(different.path)}</span> anyway?</p>
            <div class="buttons">
              <button onclick={() => (different = null)}>Cancel</button>
              <button onclick={() => locate(f)}>Pick another…</button>
              <button class="primary" onclick={() => locate(f, different!.path, true)}>Use this file</button>
            </div>
          </div>
        {:else}
          <div class="actions">
            {#if busy.has(f.id)}<span class="working">Working…</span>{/if}
            {#if f.kind === 'duplicate'}
              <button onclick={() => settle(f.id, { type: 'keep_both' })}>Keep all</button>
            {:else if f.kind === 'missing'}
              <button class="quiet" onclick={() => (confirming = { id: f.id, type: 'forget' })} title="Take the track out of Booth">Remove from library…</button>
              {#if !f.left}<button onclick={() => settle(f.id, { type: 'leave' })} title="The track stays, with its stars and playlist places, but won’t play">Keep without the file</button>{/if}
              {#if f.canLocate}<button class="primary" onclick={() => locate(f)} title="Point Booth at the file where it is now">Locate…</button>{/if}
            {:else}
              <button onclick={() => settle(f.id, { type: 'acknowledge' })}>Acknowledge</button>
            {/if}
          </div>
        {/if}
      </div>
{/snippet}

<style>
  .attention { padding: 16px 20px; overflow-y: auto; height: 100%; }
  .empty { color: var(--text-subtle); padding: 40px 0; text-align: center; }
  .group { margin-bottom: 32px; max-width: 1100px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  h2 { font-size: 14px; font-weight: 600; margin: 0; }
  .n { color: var(--text-subtle); font-weight: 400; margin-left: 4px; }
  .detail { color: var(--text-subtle); font-size: 12px; margin: 4px 0 12px; }

  .finding { border: 1px solid var(--border); border-radius: var(--radius, 6px); margin-bottom: 10px; overflow: hidden; transition: opacity 120ms; }
  .finding.choosing { border-color: var(--border-strong); }
  .finding.busy { opacity: 0.5; pointer-events: none; }
  .finding.focused { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  details.left > summary { cursor: pointer; list-style: none; display: flex; align-items: center; gap: 6px; }
  details.left > summary::-webkit-details-marker { display: none; }
  details.left > summary::before { content: '▸'; color: var(--text-subtle); font-size: 11px; }
  details.left[open] > summary::before { content: '▾'; }
  .picked { font-family: var(--font-mono, ui-monospace, monospace); overflow-wrap: anywhere; }
  .reason { color: var(--warn); font-size: 12px; padding: 8px 12px 0; }

  .file { display: flex; align-items: center; gap: 12px; padding: 8px 12px; border-left: 2px solid transparent; }
  .file + .file { border-top: 1px solid var(--border); }
  .file.keep { background: var(--accent-bg); border-left-color: var(--accent); }
  .file.leave .what { opacity: 0.55; }
  .what { min-width: 0; flex: 1; font-size: 13px; display: flex; flex-direction: column; gap: 2px; }
  .art { position: relative; width: 44px; height: 44px; padding: 0; border-radius: var(--radius-sm, 4px); overflow: hidden; background: var(--bg-sunken); border: 1px solid var(--border); flex-shrink: 0; align-self: flex-start; }
  .art img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .art .glyph { position: absolute; inset: 0; display: grid; place-items: center; font-size: 14px; color: #fff; background: rgba(0, 0, 0, 0.35); opacity: 0.85; transition: opacity 120ms, background 120ms; }
  .art:hover .glyph { opacity: 1; background: rgba(0, 0, 0, 0.55); }
  .art.playing { border-color: var(--accent); }
  .art.playing .glyph { background: rgba(0, 0, 0, 0.55); opacity: 1; }
  .release { font-size: 12px; }
  .link { background: none; border: none; padding: 0; color: var(--text); font-size: 12px; text-decoration: underline; text-decoration-color: var(--border-strong); text-underline-offset: 2px; white-space: normal; text-align: left; }
  .link:hover { background: none; color: var(--accent); text-decoration-color: var(--accent); }
  .link.open { color: var(--accent); text-decoration-color: var(--accent); }
  .facts { font-size: 11px; color: var(--text-muted, var(--text-subtle)); font-variant-numeric: tabular-nums; }
  .line { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; row-gap: 0; min-width: 0; }
  .title { font-weight: 500; overflow-wrap: anywhere; }
  .sub { color: var(--text-subtle); overflow-wrap: anywhere; }
  .tag { font-size: 11px; color: var(--accent); flex-shrink: 0; }
  .path { font-size: 11px; color: var(--text-subtle); font-family: var(--font-mono, ui-monospace, monospace); overflow-wrap: anywhere; }
  .path mark { background: var(--warn-bg); color: var(--warn); outline: 1px solid var(--warn-border, transparent); border-radius: 2px; padding: 0 2px; font-weight: 600; }

  .badge { font-size: 11px; font-weight: 500; padding: 2px 8px; border-radius: 10px; flex-shrink: 0; }
  .badge.keep { color: var(--accent); background: var(--accent-bg); border: 1px solid var(--accent-border, var(--accent)); }
  .badge.leave { color: var(--text-subtle); border: 1px solid var(--border); }

  .actions { display: flex; gap: 8px; align-items: center; justify-content: flex-end; padding: 8px 12px; border-top: 1px solid var(--border); background: var(--bg-sunken); }
  .working { font-size: 12px; color: var(--text-subtle); margin-right: auto; }
  .confirm-strip { display: flex; align-items: center; gap: 16px; padding: 10px 12px; border-top: 1px solid var(--border); background: var(--bg-sunken); flex-wrap: wrap; }
  .confirm-strip p { margin: 0; font-size: 12px; color: var(--text-muted, var(--text)); flex: 1 1 280px; }
  .buttons { display: flex; gap: 8px; margin-left: auto; }
  .confirm { font-size: 12px; display: inline-flex; gap: 6px; align-items: center; flex-wrap: wrap; }

  button { background: var(--bg-raised); border: 1px solid var(--border-strong); color: var(--text); border-radius: var(--radius-sm, 4px); padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; flex-shrink: 0; }
  button:hover { background: var(--bg-row-hover); }
  button.quiet { background: transparent; border-color: var(--border); color: var(--text-muted, var(--text)); }
  button.quiet:hover { border-color: var(--border-strong); color: var(--text); }
  button.primary { border-color: var(--accent); color: var(--accent); }
  button.danger { border-color: var(--danger); color: var(--danger); }
  button.danger:hover { background: var(--danger-bg); }
</style>
