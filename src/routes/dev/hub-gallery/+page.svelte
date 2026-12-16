<script lang="ts">
  /** Settings and the title bar's status icons in every made-up state (BOO-214, BOO-318). Dev only. */
  import Gallery from '$lib/dev/Gallery.svelte';
  import { HUB_STATES } from '$lib/dev/hubStates';
</script>

<Gallery
  gallery="settings"
  title="Settings and status icons, every state"
  intro="Made-up library states drawn by the real cards and title bar. Nothing here talks to the server, so the buttons are safe to press, but the windows they open don’t show. Edit the states in src/lib/dev/hubStates.ts."
  states={HUB_STATES}
  frameSrc={(id) => `/dev/hub-gallery/frame?state=${id}`}
/>
