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
  import { textNodes } from '$lib/dev/galleryText';

  const id = new URLSearchParams(location.search).get('state');
  const state = HUB_STATES.find((s) => s.id === id) ?? HUB_STATES[0];

  const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
  const answer = (body: unknown) => (body === null ? new Promise<Response>(() => {}) : json(body));

  window.fetch = ((input: RequestInfo | URL) => {
    const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).pathname;
    if (path === '/api/library/hub') return answer(state.summary);
    if (path === '/api/backup') return answer(state.backup);
    if (path === '/api/analysis') return answer(state.analysis);
    if (path === '/api/setup/discogs') return json({ status: state.discogsProblem ? 'invalid_token' : 'ok' });
    console.info('[hub-gallery] not sent:', path);
    return json({});
  }) as typeof fetch;

  hub.summary = null;
  hub.discogsProblem = state.discogsProblem ? 'invalid_token' : null;
  hub.syncing = state.syncing ?? null;

  // Tell the gallery how tall this state is and what it says; mark the wording the gallery picks.
  let root: HTMLDivElement;
  let marked: string[] = [];
  function mark() {
    const keys = new Set(marked);
    const ranges = textNodes(root).filter((t) => keys.has(t.key)).map((t) => {
      const r = new Range();
      r.selectNodeContents(t.node);
      return r;
    });
    CSS.highlights.set('gallery-new', new Highlight(...ranges));
  }
  onMount(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const report = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const texts = [...new Set(textNodes(root).map((t) => t.key))];
        parent.postMessage({ hubGallery: state.id, height: root.scrollHeight, texts }, location.origin);
        mark();
      }, 150);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || !Array.isArray(e.data?.highlight)) return;
      marked = e.data.highlight;
      mark();
    };
    addEventListener('message', onMessage);
    const ro = new ResizeObserver(report);
    ro.observe(root);
    const mo = new MutationObserver(report);
    mo.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    return () => { ro.disconnect(); mo.disconnect(); clearTimeout(timer); removeEventListener('message', onMessage); };
  });
</script>

<div class="frame" bind:this={root}><LibraryHub /></div>

<style>
  :global(html), :global(body) { height: auto; overflow: hidden; }
  .frame :global(.hub) { height: auto; overflow: visible; }
  :global(::highlight(gallery-new)) { background-color: rgba(255, 214, 0, 0.32); color: #fff; }
</style>
