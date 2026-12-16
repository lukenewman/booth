<script lang="ts">
  /** The first run in every made-up state (BOO-205). Dev only: its route leaves this out of builds. */
  import Gallery from './Gallery.svelte';
  import { FIRST_RUN_STATES } from './firstRunStates';
</script>

<Gallery
  gallery="first-run"
  title="First run, every state"
  intro="What a new DJ sees, in the order they meet it, drawn by the real screens over made-up answers. Nothing here talks to the server, so the buttons are safe to press. “Your music is coming in”, landing in Browse and the first-visit notes aren’t built yet. Edit the states in src/lib/dev/firstRunStates.ts."
  states={FIRST_RUN_STATES}
  frameSrc={(id) => `/dev/first-run/frame?state=${id}`}
/>
