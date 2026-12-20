<script lang="ts">
  /**
   * One made-up state of Settings under the title bar, for the gallery's frames (BOO-214). Every
   * request the page makes is answered here from the state, and nothing reaches the server, so
   * buttons can't change the real library.
   */
  import DesktopTitlebar from '$lib/components/DesktopTitlebar.svelte';
  import LibraryHub from '$lib/components/hub/LibraryHub.svelte';
  import GalleryFrame from '$lib/dev/GalleryFrame.svelte';
  import { HUB_STATES } from '$lib/dev/hubStates';
  import { analysis } from '$lib/stores/analysis.svelte';
  import { hub } from '$lib/stores/hub.svelte';
  import { statusBar } from '$lib/stores/statusBar.svelte';

  const id = new URLSearchParams(location.search).get('state');
  const fixture = HUB_STATES.find((s) => s.id === id) ?? HUB_STATES[0];

  const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
  const answer = (body: unknown) => (body === null ? new Promise<Response>(() => {}) : json(body));

  // Time left is measured between two looks at the progress, so a state that shows it answers with the earlier one first.
  let earlier = fixture.earlier;

  window.fetch = ((input: RequestInfo | URL) => {
    const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).pathname;
    if (path === '/api/library/hub') return answer(fixture.summary);
    if (path === '/api/backup') return answer(fixture.backup);
    if (path === '/api/analysis') return answer(fixture.analysis && earlier ? { ...fixture.analysis, done: earlier.done } : fixture.analysis);
    if (path === '/api/analysis/failures') return json({ groups: fixture.failures ?? [] });
    if (path === '/api/rekordbox/import') return json(fixture.rekordboxImport ?? { phase: 'idle' });
    if (path === '/api/setup/discogs') return json({ status: fixture.discogsProblem ? 'invalid_token' : 'ok' });
    console.info('[hub-gallery] not sent:', path);
    return json({});
  }) as typeof fetch;

  hub.summary = null;
  hub.showAllWhy = true;
  hub.discogsProblem = fixture.discogsProblem ? 'invalid_token' : null;
  hub.syncing = fixture.syncing ?? null;
  statusBar.available = true;

  async function drive(root: HTMLElement) {
    if (earlier) {
      const { minutesAgo } = earlier;
      const start = Date.now();
      await analysis.load();
      // A look every minute, as a long gap would read as the Mac having slept. The clock stops at the last one,
      // or the time left would creep up while the frame sits there.
      for (let m = 1; m <= minutesAgo; m++) {
        Date.now = () => start + m * 60_000;
        if (m === minutesAgo) earlier = undefined;
        await analysis.load();
      }
    }
    statusBar.open = fixture.open ?? null;
    if (fixture.openFailure) {
      const at = fixture.failures?.findIndex((g) => g.reason === fixture.openFailure) ?? -1;
      for (let i = 0; i < 50 && !root.querySelector('details'); i++) await new Promise((r) => setTimeout(r, 100));
      root.querySelectorAll('details')[at]?.setAttribute('open', '');
    }
  }
</script>

<GalleryFrame id={fixture.id} {drive}>
  <DesktopTitlebar browser />
  <div class="page"><LibraryHub /></div>
</GalleryFrame>

<style>
  .page { padding-top: var(--titlebar-h); }
  .page :global(.hub) { height: auto; overflow: visible; }
</style>
