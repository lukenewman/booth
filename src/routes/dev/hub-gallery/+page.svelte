<script lang="ts">
  /**
   * Every made-up state of Your library on one page, each drawn by the real cards in its own frame
   * (BOO-214). For reviewing copy that only shows in some library states. Dev only.
   */
  import { onMount } from 'svelte';
  import { HUB_STATES } from '$lib/dev/hubStates';
  import { highlights, type HighlightMode } from '$lib/dev/galleryText';

  let width = $state(1120);
  let heights = $state<Record<string, number>>({});
  let texts = $state<Record<string, string[]>>({});
  let mode = $state<HighlightMode>('first');
  const frames: Record<string, HTMLIFrameElement> = {};

  const order = HUB_STATES.map((s) => s.id);
  const marked = $derived(highlights(order, texts, mode));
  // Send each frame its marks whenever they change.
  $effect(() => {
    for (const id of order) frames[id]?.contentWindow?.postMessage({ highlight: $state.snapshot(marked[id] ?? []) }, location.origin);
  });

  onMount(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || !e.data?.hubGallery) return;
      heights[e.data.hubGallery] = e.data.height;
      texts[e.data.hubGallery] = e.data.texts;
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  });
</script>

<svelte:head><title>Your library: every state</title></svelte:head>

<div class="gallery">
  <header>
    <h1>Your library, every state</h1>
    <p>Made-up library states drawn by the real cards. Nothing here talks to the server, so the buttons are safe to press, but the windows they open don't show. Edit the states in <code>src/lib/dev/hubStates.ts</code>.</p>
    <div class="widths">
      Width:
      <button class:on={width === 1120} onclick={() => (width = 1120)}>Laptop</button>
      <button class:on={width === 760} onclick={() => (width = 760)}>Narrow window</button>
    </div>
    <div class="widths">
      Highlight:
      <button class:on={mode === 'first'} onclick={() => (mode = 'first')} title="Each piece of wording is marked where it first appears, so reading top to bottom shows it once">First time it appears</button>
      <button class:on={mode === 'only'} onclick={() => (mode = 'only')} title="Wording no other state shows">Only in this state</button>
      <button class:on={mode === 'off'} onclick={() => (mode = 'off')}>Off</button>
      <small>Numbers, times and dates count as the same wording.</small>
    </div>
    <nav>
      {#each HUB_STATES as s (s.id)}<a href="#{s.id}">{s.title}{#if mode !== 'off' && texts[s.id]} <b>{marked[s.id]?.length ?? 0}</b>{/if}</a>{/each}
    </nav>
  </header>

  {#each HUB_STATES as s (s.id)}
    <section id={s.id}>
      <h2>{s.title}{#if mode !== 'off' && texts[s.id]} <span class="count">{marked[s.id]?.length ?? 0} highlighted</span>{/if}</h2>
      <p class="shows">{s.shows}</p>
      <iframe
        title={s.title}
        bind:this={frames[s.id]}
        src="/dev/hub-gallery/frame?state={s.id}"
        style:width="{width}px"
        style:height="{heights[s.id] ?? 600}px"
      ></iframe>
    </section>
  {/each}
</div>

<style>
  :global(html), :global(body) { height: auto; overflow: auto; }
  .gallery { padding: 28px 36px 80px; color: var(--text); }
  header { max-width: 900px; margin-bottom: 24px; }
  h1 { font-size: 22px; margin: 0 0 8px; font-weight: 600; }
  header p { color: var(--text-subtle); font-size: 13px; line-height: 1.5; margin: 0 0 12px; }
  .widths { font-size: 12px; color: var(--text-subtle); margin-bottom: 12px; }
  .widths button { font: inherit; padding: 3px 10px; margin-left: 4px; border-radius: 6px; border: 1px solid var(--border, #444); background: none; color: inherit; cursor: pointer; }
  .widths button.on { background: var(--text); color: var(--bg, #000); }
  nav { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; }
  nav a { color: var(--text-subtle); }
  section { margin-top: 36px; padding-top: 20px; border-top: 1px solid var(--border, #333); }
  h2 { font-size: 15px; margin: 0 0 4px; font-weight: 600; }
  .count, nav b { font-weight: 500; font-size: 11px; padding: 1px 6px; border-radius: 8px; background: rgba(255, 214, 0, 0.32); color: var(--text); }
  .count { margin-left: 6px; vertical-align: 2px; }
  .widths small { margin-left: 8px; }
  .shows { color: var(--text-subtle); font-size: 13px; margin: 0 0 12px; }
  iframe { display: block; border: 1px solid var(--border, #333); border-radius: 10px; background: var(--bg, transparent); max-width: 100%; }
</style>
