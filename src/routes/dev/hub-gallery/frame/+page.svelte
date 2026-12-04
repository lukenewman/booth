<script lang="ts">
  /**
   * One made-up state of Your library, for the gallery's frames (BOO-214). Every request the page
   * makes is answered here from the state, and nothing reaches the server, so buttons can't change
   * the real library.
   */
  import { onMount } from 'svelte';
  import LibraryHub from '$lib/components/hub/LibraryHub.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { HUB_STATES } from '$lib/dev/hubStates';
  import { textKey, textNodes } from '$lib/dev/galleryText';
  import type { NoteMarker } from '$lib/dev/copyNotes';

  const id = new URLSearchParams(location.search).get('state');
  const fixture = HUB_STATES.find((s) => s.id === id) ?? HUB_STATES[0];

  const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
  const answer = (body: unknown) => (body === null ? new Promise<Response>(() => {}) : json(body));

  window.fetch = ((input: RequestInfo | URL) => {
    const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).pathname;
    if (path === '/api/library/hub') return answer(fixture.summary);
    if (path === '/api/backup') return answer(fixture.backup);
    if (path === '/api/analysis') return answer(fixture.analysis);
    if (path === '/api/setup/discogs') return json({ status: fixture.discogsProblem ? 'invalid_token' : 'ok' });
    console.info('[hub-gallery] not sent:', path);
    return json({});
  }) as typeof fetch;

  hub.summary = null;
  hub.discogsProblem = fixture.discogsProblem ? 'invalid_token' : null;
  hub.syncing = fixture.syncing ?? null;

  // Suggested edits shown in place of the real wording: what each node really says, and what it shows.
  const previewed = new WeakMap<Text, { orig: string; shown: string }>();
  const own = (node: Text) => {
    const p = previewed.get(node);
    return p && node.nodeValue === p.shown ? p.orig : (node.nodeValue ?? '');
  };

  let root: HTMLDivElement;
  let marked: string[] = [];
  let notes: NoteMarker[] = [];
  let preview: Record<string, string> = {};
  let noteMode = $state(false);
  let markers = $state<{ n: number; done: boolean; x: number; y: number }[]>([]);

  function draw() {
    const nodes = textNodes(root, own);
    // Suggested wording in or out.
    for (const { node, key } of nodes) {
      const want = preview[key];
      const p = previewed.get(node);
      if (want !== undefined && node.nodeValue !== want) {
        previewed.set(node, { orig: own(node), shown: want });
        node.nodeValue = want;
      } else if (want === undefined && p && node.nodeValue === p.shown) {
        node.nodeValue = p.orig;
        previewed.delete(node);
      }
    }
    const range = (node: Text) => { const r = new Range(); r.selectNodeContents(node); return r; };
    const keys = new Set(marked);
    CSS.highlights.set('gallery-new', new Highlight(...nodes.filter((t) => keys.has(t.key)).map((t) => range(t.node))));
    const byKey = new Map(notes.map((m) => [m.key, m]));
    CSS.highlights.set('gallery-note', new Highlight(...nodes.filter((t) => byKey.get(t.key)?.done === false).map((t) => range(t.node))));
    // One marker after each noted piece of wording, placed against the root.
    const base = root.getBoundingClientRect();
    const placed: { key: string; n: number; done: boolean; x: number; y: number }[] = [];
    for (const { node, key } of nodes) {
      const m = byKey.get(key);
      if (!m) continue;
      const rects = range(node).getClientRects();
      const last = rects[rects.length - 1];
      if (last) placed.push({ key, n: m.n, done: m.done, x: last.right - base.left + 2, y: last.top - base.top - 6 });
    }
    markers = placed;
    // The margin lists notes in the order their wording appears.
    parent.postMessage({ hubGallery: fixture.id, markerOrder: [...new Set(placed.map((p) => p.key))] }, location.origin);
  }

  /** In note mode a click on wording asks the gallery for a note on it, and does nothing else. */
  function onClick(e: MouseEvent) {
    if (!noteMode) return;
    e.preventDefault();
    e.stopPropagation();
    const at = document.caretRangeFromPoint(e.clientX, e.clientY)?.startContainer;
    let node: Text | null = at instanceof Text && textKey(own(at)) ? at : null;
    if (!node && e.target instanceof Element) node = textNodes(e.target, own)[0]?.node ?? null;
    if (!node) return;
    const card = node.parentElement?.closest('section.card')?.querySelector('h2')?.textContent?.trim() ?? 'Page';
    parent.postMessage({ hubGallery: fixture.id, noteAt: { key: textKey(own(node)), text: own(node).replace(/\s+/g, ' ').trim(), card } }, location.origin);
  }

  onMount(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const report = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const texts = [...new Set(textNodes(root, own).map((t) => t.key))];
        parent.postMessage({ hubGallery: fixture.id, height: root.scrollHeight, texts }, location.origin);
        draw();
      }, 150);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || !e.data) return;
      const d = e.data;
      if (Array.isArray(d.highlight)) marked = d.highlight;
      if (Array.isArray(d.notes)) notes = d.notes;
      if (d.preview) preview = d.preview;
      if (typeof d.noteMode === 'boolean') noteMode = d.noteMode;
      draw();
    };
    addEventListener('message', onMessage);
    root.addEventListener('click', onClick, true);
    const ro = new ResizeObserver(report);
    ro.observe(root);
    const mo = new MutationObserver(report);
    mo.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    parent.postMessage({ hubGallery: fixture.id, ready: true }, location.origin);
    return () => { ro.disconnect(); mo.disconnect(); clearTimeout(timer); removeEventListener('message', onMessage); root.removeEventListener('click', onClick, true); };
  });
</script>

<!-- Markers sit beside the observed page, not in it, so drawing them doesn't count as the page changing. -->
<div class="wrap">
  <div class="frame" class:noting={noteMode} bind:this={root}><LibraryHub /></div>
  {#each markers as m, i (i)}<span class="marker" class:done={m.done} style:left="{m.x}px" style:top="{m.y}px">{m.n}</span>{/each}
</div>

<style>
  :global(html), :global(body) { height: auto; overflow: hidden; }
  .wrap { position: relative; }
  .frame :global(.hub) { height: auto; overflow: visible; }
  .noting, .noting :global(*) { cursor: text !important; }
  .marker { position: absolute; pointer-events: none; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: #4da3ff; color: #000; font: 600 10px/16px system-ui; text-align: center; z-index: 10; }
  .marker.done { background: #6c6; opacity: .7; }
  :global(::highlight(gallery-new)) { background-color: rgba(255, 214, 0, 0.32); color: #fff; }
  :global(::highlight(gallery-note)) { background-color: rgba(77, 163, 255, 0.35); color: #fff; }
</style>
