<script lang="ts">
  /**
   * The pretend first run itself (BOO-205): the real screens from the question to Browse, over the
   * made-up server. Reloading it starts over.
   */
  import './ownStorage';
  import { onMount } from 'svelte';
  import DesktopShell from '$lib/components/DesktopShell.svelte';
  import DesktopTitlebar from '$lib/components/DesktopTitlebar.svelte';
  import FirstRun from '$lib/components/firstrun/FirstRun.svelte';
  import { firstRun } from '$lib/stores/firstRun.svelte';
  import { createFakeServer, type Behaviour } from './fakeServer';

  import { DEV_MARKER } from './firstRunStates';

  const params = new URLSearchParams(location.search);
  const how = (kind: string) => (params.get(kind) ?? 'works') as Behaviour;
  window.fetch = createFakeServer({ itunes: how('itunes'), rekordbox: how('rekordbox'), folder: how('folder'), discogs: how('discogs') });

  onMount(() => void firstRun.load());
</script>

<svelte:head><title>{DEV_MARKER}</title></svelte:head>

<DesktopTitlebar browser />
{#if firstRun.view?.step === 'done'}<DesktopShell />{:else if firstRun.view}<FirstRun />{/if}
