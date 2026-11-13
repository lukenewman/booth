<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { toast } from '$lib/stores/toast.svelte';

  type Kind = 'missing' | 'duplicate' | 'unsupported' | 'takeover';
  interface FFile {
    fileId: string; path: string; present: boolean;
    track: { id: string; title: string; artist: string; album: string | null } | null;
    starred: boolean; note: string | null; playlists: string[]; alsoIn: string[];
  }
  interface Finding { id: string; kind: Kind; raisedAt: string; files: FFile[]; detail: string | null }

  let { onChanged }: { onChanged?: () => void } = $props();

  let findings = $state<Finding[]>([]);
  let loaded = $state(false);
  /** Findings with a settle in flight; each stays dimmed until its own request finishes. */
  const busy = new SvelteSet<string>();
  /** The destructive action waiting for a second click: finding id + action. */
  let confirming = $state<{ id: string; type: 'keep_one' | 'forget'; fileId?: string } | null>(null);
  let confirmingBulk = $state<Kind | null>(null);

  const KINDS: { kind: Kind; title: string; detail: string; bulk: string }[] = [
    { kind: 'missing', title: 'Missing files', detail: 'Music.app lists these, but the file isn’t on disk. Putting the file back, or fixing it in Music.app, clears it.', bulk: 'Leave all as they are' },
    { kind: 'duplicate', title: 'Duplicates', detail: 'The same audio in more than one file. Same recording on an album and a compilation can be fine.', bulk: 'Keep all copies' },
    { kind: 'unsupported', title: 'Unsupported files', detail: 'Booth can’t read these files’ tags. They stay listed in their source.', bulk: 'Acknowledge all' },
    { kind: 'takeover', title: 'Couldn’t copy into Booth', detail: 'Booth left these releases linked, exactly as they were. Letting Booth manage one again after fixing the reason clears it.', bulk: 'Acknowledge all' },
  ];
  const groups = $derived(KINDS.map((k) => ({ ...k, items: findings.filter((f) => f.kind === k.kind) })).filter((g) => g.items.length));

  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    const res = await fetch('/api/attention');
    const next = (await res.json()).findings;
    if (seq !== loadSeq) return; // a newer load already landed; don't bring back settled rows
    findings = next;
    loaded = true;
  }
  onMount(load);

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

  async function settleAll(kind: Kind) {
    confirmingBulk = null;
    const res = await fetch('/api/attention/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind }) });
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
</script>

<div class="attention">
  {#if loaded && groups.length === 0}
    <div class="empty">Nothing needs attention.</div>
  {/if}
  {#each groups as g (g.kind)}
    <section class="group">
      <header>
        <h2>{g.title} <span class="n">{g.items.length}</span></h2>
        {#if confirmingBulk === g.kind}
          <span class="confirm">{g.bulk}: {g.items.length} {g.items.length === 1 ? 'item' : 'items'}?
            <button class="primary" onclick={() => settleAll(g.kind)}>Yes</button>
            <button onclick={() => (confirmingBulk = null)}>Cancel</button></span>
        {:else}
          <button onclick={() => (confirmingBulk = g.kind)}>{g.bulk}</button>
        {/if}
      </header>
      <p class="detail">{g.detail}</p>
      {#each g.items as f (f.id)}
        {@const keeping = f.kind === 'duplicate' && confirming?.id === f.id ? confirming.fileId : undefined}
        <div class="finding" class:busy={busy.has(f.id)} class:choosing={!!keeping}>
          {#if f.detail}<div class="reason">{f.detail}</div>{/if}
          {#each f.files as file (file.fileId)}
            <div class="file" class:keep={keeping === file.fileId} class:leave={keeping && keeping !== file.fileId}>
              <div class="what">
                <div class="line">
                  {#if file.track}<span class="title">{file.track.title}</span><span class="sub">{file.track.artist}{file.track.album ? ` · ${file.track.album}` : ''}</span>{/if}
                  {#if file.starred}<span class="tag">★</span>{/if}
                  {#if file.note}<span class="tag" title={file.note}>note</span>{/if}
                  {#if file.playlists.length}<span class="tag" title={file.playlists.join(', ')}>{file.playlists.length} playlist{file.playlists.length === 1 ? '' : 's'}</span>{/if}
                </div>
                <div class="path" title={file.path}>{fileName(file.path)}</div>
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
              <p>{#if f.files[0].alsoIn.length}The track stays (it’s also in {f.files[0].alsoIn.map(sourceName).join(', ')}); this only takes the missing file out of the library.{:else}Forget this track? It goes with {losses(f.files[0])}.{/if}</p>
              <div class="buttons">
                <button onclick={() => (confirming = null)}>Cancel</button>
                <button class="danger" onclick={() => settle(f.id, { type: 'forget' })}>Forget</button>
              </div>
            </div>
          {:else}
            <div class="actions">
              {#if busy.has(f.id)}<span class="working">Working…</span>{/if}
              {#if f.kind === 'duplicate'}
                <button onclick={() => settle(f.id, { type: 'keep_both' })}>Keep all</button>
              {:else if f.kind === 'missing'}
                <button onclick={() => (confirming = { id: f.id, type: 'forget' })}>Forget the track…</button>
                <button onclick={() => settle(f.id, { type: 'leave' })}>Leave it</button>
              {:else}
                <button onclick={() => settle(f.id, { type: 'acknowledge' })}>Acknowledge</button>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </section>
  {/each}
</div>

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
  .reason { color: var(--warn); font-size: 12px; padding: 8px 12px 0; }

  .file { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 8px 12px; border-left: 2px solid transparent; }
  .file + .file { border-top: 1px solid var(--border); }
  .file.keep { background: var(--accent-bg); border-left-color: var(--accent); }
  .file.leave .what { opacity: 0.55; }
  .what { min-width: 0; flex: 1; font-size: 13px; }
  .line { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .title { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex-shrink: 1; }
  .sub { color: var(--text-subtle); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex-shrink: 2; min-width: 0; }
  .tag { font-size: 11px; color: var(--accent); flex-shrink: 0; }
  .path { margin-top: 2px; font-size: 11px; color: var(--text-subtle); font-family: var(--font-mono, ui-monospace, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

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
