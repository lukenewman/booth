<script lang="ts">
  /**
   * "Missing" beside a track whose local file is gone (BOO-263). Without it a
   * missing track looked like any other, just dimmer. Clicking opens Needs
   * attention, where missing files are put right or forgotten. The cloud has
   * no files and no attention list, so there it is only a label. Needs
   * attention opens at this track's file, even one left as it is (BOO-262).
   */
  import { CLOUD } from '$lib/cloudMode';
  import { explorerState } from '$lib/stores/explorerState.svelte';
  import { attentionFocus } from '$lib/stores/attentionFocus.svelte';

  let { trackId }: { trackId: string } = $props();

  const why = 'The file for this track isn’t on disk. Open Needs attention to locate it.';
  const open = (e: Event) => {
    e.stopPropagation();
    attentionFocus.trackId = trackId;
    explorerState.setNav({ section: 'library', item: 'attention' });
  };
</script>

{#if CLOUD}
  <span class="missing" title="The file for this track isn’t on disk">Missing</span>
{:else}
  <span
    class="missing link"
    role="link"
    tabindex="-1"
    title={why}
    aria-label="Missing file. {why}"
    onclick={open}
    ondblclick={(e) => e.stopPropagation()}
    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') open(e); }}
  >Missing</span>
{/if}

<style>
  .missing {
    display: inline-block;
    flex: none;
    margin-left: 6px;
    padding: 0 5px;
    border: 1px solid var(--warn-border);
    border-radius: var(--radius-sm);
    background: var(--warn-bg);
    color: var(--warn);
    font-size: 10.5px;
    line-height: 15px;
    vertical-align: 1px;
    white-space: nowrap;
  }
  .link { cursor: pointer; }
  .link:hover { border-color: var(--warn); }
</style>
