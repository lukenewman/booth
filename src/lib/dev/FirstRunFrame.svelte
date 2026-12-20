<script lang="ts">
  /**
   * One made-up state of the first run, for the gallery's frames (BOO-205). The fake server is in
   * place before any screen mounts, so nothing reaches the real one.
   */
  import './ownStorage';
  import { tick } from 'svelte';
  import DesktopShell from '$lib/components/DesktopShell.svelte';
  import DesktopTitlebar from '$lib/components/DesktopTitlebar.svelte';
  import FirstRun from '$lib/components/firstrun/FirstRun.svelte';
  import { firstRun } from '$lib/stores/firstRun.svelte';
  import { musicLibrary } from '$lib/stores/musicLibrary.svelte';
  import { rekordboxImport } from '$lib/stores/rekordboxImport.svelte';
  import { createFakeServer } from './fakeServer';
  import { DEV_MARKER, FIRST_RUN_STATES } from './firstRunStates';
  import GalleryFrame from './GalleryFrame.svelte';

  const id = new URLSearchParams(location.search).get('state');
  const state = FIRST_RUN_STATES.find((s) => s.id === id) ?? FIRST_RUN_STATES[0];

  const fake = createFakeServer({ itunes: 'works', rekordbox: 'works', folder: 'works', discogs: 'works', view: state.view, furnished: true });
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
    const answer = state.answers?.[`${init?.method ?? 'GET'} ${path}`];
    if (answer === 'never') return new Promise<Response>(() => {});
    if (answer) return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } }));
    return fake(input, init);
  }) as typeof fetch;

  firstRun.view = state.view;
  firstRun.introSeen = !state.intro;
  firstRun.screen = state.screen ?? null;
  firstRun.behind = !!state.behind;
  if (state.reading) musicLibrary.reading = state.reading;
  if (state.phase) musicLibrary.phase = state.phase;
  if (state.rekordbox) rekordboxImport.state = state.rekordbox;
  if (state.pick) musicLibrary.pick = state.pick;

  /** Waits up to 5 s for an element; a state that can't be reached says so, rather than passing for the one before it. */
  async function until<T extends HTMLElement>(what: string, find: () => T | null | undefined): Promise<T> {
    for (let i = 0; i < 50; i++) {
      const found = find();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`[first-run gallery] ${state.id}: never found ${what}`);
  }

  async function drive(root: HTMLElement) {
    if (state.pickOption) {
      (await until(`“${state.pickOption}”`, () => [...root.querySelectorAll('label')].find((l) => l.textContent?.trim().startsWith(state.pickOption!)))).click();
      await tick(); // the page reacts first: picking can disable the button pressed next
    }
    for (const label of state.press ?? []) {
      const button = await until(`“${label}”`, () => [...root.querySelectorAll('button')].find((b) => !b.disabled && b.textContent?.trim().startsWith(label)));
      button.click();
    }
  }
</script>

<svelte:head><title>{DEV_MARKER}</title></svelte:head>

<GalleryFrame id={state.id} {drive}>
  <DesktopTitlebar browser />
  <div class="page">{#if state.nav}<DesktopShell />{:else}<FirstRun offerRestore={!state.noRestore} />{/if}</div>
</GalleryFrame>

<style>
  /* Keeps the page's space for the title bar inside it, so the frame counts it in its height. */
  .page { display: flow-root; }
  /* The frame is as tall as its page, so the page can't be as tall as its frame. */
  .page :global(.first-run) { height: auto; min-height: 480px; overflow: visible; }
  .page :global(.shell) { height: 640px; }
</style>
