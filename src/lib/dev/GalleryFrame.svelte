<script lang="ts">
  /**
   * One state's page inside a gallery frame (BOO-214): highlights new wording, shows suggested
   * edits and note markers, and tells the gallery its height and wording. The page that uses it
   * answers every request itself, so nothing reaches the server.
   */
  import { onMount, type Snippet } from 'svelte';
  import { textKey, textNodes } from './galleryText';
  import type { NoteMarker } from './copyNotes';

  let { id, drive, children }: {
    /** The state's id. */
    id: string;
    /** Puts the page in its state once it's mounted (opens a popover, presses a button). */
    drive?: (root: HTMLElement) => Promise<void>;
    children: Snippet;
  } = $props();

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
    const placed: { n: number; done: boolean; x: number; y: number }[] = [];
    for (const { node, key } of nodes) {
      const m = byKey.get(key);
      if (!m) continue;
      const rects = range(node).getClientRects();
      const last = rects[rects.length - 1];
      if (last) placed.push({ n: m.n, done: m.done, x: last.right - base.left + 2, y: last.top - base.top - 6 });
    }
    markers = placed;
  }

  /** The card a note belongs to: the nearest named one, else the nearest Settings card's heading. */
  function cardOf(node: Text): string {
    const el = node.parentElement;
    return el?.closest<HTMLElement>('[data-card]')?.dataset.card ?? el?.closest('section.card')?.querySelector('h2')?.textContent?.trim() ?? 'Page';
  }

  /** In note mode a press on wording must not close the popover it is in, or any other. */
  function onPointerDown(e: PointerEvent) {
    if (noteMode) e.stopImmediatePropagation();
  }

  /** The page's height, with room for a popover that hangs lower than the page under it. */
  function height(): number {
    const base = root.getBoundingClientRect().top;
    const popovers = [...root.querySelectorAll('[role="dialog"]')].map((el) => el.getBoundingClientRect().bottom - base + 24);
    return Math.ceil(Math.max(root.scrollHeight, ...popovers));
  }

  /** In note mode a click on wording asks the gallery for a note on it, and does nothing else. The presses drive() makes still work. */
  function onClick(e: MouseEvent) {
    if (!noteMode || !e.isTrusted) return;
    e.preventDefault();
    e.stopPropagation();
    const at = document.caretRangeFromPoint(e.clientX, e.clientY)?.startContainer;
    let node: Text | null = at instanceof Text && textKey(own(at)) ? at : null;
    if (!node && e.target instanceof Element) node = textNodes(e.target, own)[0]?.node ?? null;
    if (!node) return;
    const card = cardOf(node);
    parent.postMessage({ galleryState: id, noteAt: { key: textKey(own(node)), text: own(node).replace(/\s+/g, ' ').trim(), card } }, location.origin);
  }

  onMount(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const report = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const texts = [...new Set(textNodes(root, own).map((t) => t.key))];
        parent.postMessage({ galleryState: id, height: height(), texts }, location.origin);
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
    // Before any popover's own outside-press listener: those are added when one opens, in drive() or later.
    addEventListener('pointerdown', onPointerDown, true);
    const ro = new ResizeObserver(report);
    ro.observe(root);
    const mo = new MutationObserver(report);
    mo.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    parent.postMessage({ galleryState: id, ready: true }, location.origin);
    void drive?.(root);
    return () => { ro.disconnect(); mo.disconnect(); clearTimeout(timer); removeEventListener('message', onMessage); root.removeEventListener('click', onClick, true); removeEventListener('pointerdown', onPointerDown, true); };
  });
</script>

<!-- Markers sit beside the observed page, not in it, so drawing them doesn't count as the page changing. -->
<div class="wrap">
  <div class="frame" class:noting={noteMode} bind:this={root}>{@render children()}</div>
  {#each markers as m, i (i)}<span class="marker" class:done={m.done} style:left="{m.x}px" style:top="{m.y}px">{m.n}</span>{/each}
</div>

<style>
  :global(html), :global(body) { height: auto; overflow: hidden; }
  .wrap { position: relative; }
  .noting, .noting :global(*) { cursor: text !important; }
  .marker { position: absolute; pointer-events: none; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: #4da3ff; color: #000; font: 600 10px/16px system-ui; text-align: center; z-index: 200; }
  .marker.done { background: #6c6; opacity: .7; }
  :global(::highlight(gallery-new)) { background-color: rgba(255, 214, 0, 0.32); color: #fff; }
  :global(::highlight(gallery-note)) { background-color: rgba(77, 163, 255, 0.35); color: #fff; }
</style>
