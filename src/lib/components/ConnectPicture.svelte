<script lang="ts">
  /**
   * Small drawings of where to click outside Booth, beside the words that say the same: the Music
   * app's export menu, macOS's privacy switch, and the Discogs token page. Drawn rather than
   * screenshots, so there's nobody's library in them and they fit any size.
   */
  let { of }: { of: 'music-export' | 'macos-privacy' | 'discogs-token' } = $props();

  const LABELS = {
    'music-export': 'The Music app’s File menu, open at Library, with Export Library chosen',
    'macos-privacy': 'System Settings, Media & Apple Music, with the switch beside booth turned on',
    'discogs-token': 'The Discogs page after pressing Generate new token, showing an example token',
  };
</script>

<div class="picture" role="img" aria-label={LABELS[of]}>
  {#if of === 'music-export'}
    <div class="menubar"><b>Music</b><span class="on">File</span><span>Edit</span><span>Song</span><span>View</span></div>
    <div class="menus">
      <div class="menu"><span>New</span><span>Import…</span><span class="on">Library<i>›</i></span></div>
      <div class="menu sub"><span>Import Playlist…</span><span>Export Playlist…</span><span class="on">Export Library…</span></div>
    </div>
  {:else if of === 'macos-privacy'}
    <div class="crumbs"><span>Privacy &amp; Security</span><i>›</i><b>Media &amp; Apple Music</b></div>
    <div class="line"><span class="app">b</span><span>booth</span><span class="switch"></span></div>
  {:else}
    <div class="crumbs"><b>Personal access token</b></div>
    <div class="line"><code>aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJkLmN</code></div>
    <div class="line"><span class="push">Generate new token</span><span class="aside">Example: yours will be different</span></div>
  {/if}
</div>

<style>
  .picture {
    margin: 0 0 12px; padding: 10px 12px; max-width: 420px; font-size: 11.5px; line-height: 1.4; color: var(--text-muted);
    background: var(--bg-sunken); border: 1px solid var(--border); border-radius: 8px; user-select: none;
  }
  b { font-weight: 600; color: var(--text); }
  i { font-style: normal; color: var(--text-subtle); }
  .on { background: var(--accent); color: var(--bg-sunken); border-radius: 4px; }
  .on i { color: inherit; }
  .menubar { display: flex; gap: 4px; align-items: center; }
  .menubar > * { padding: 2px 7px; }
  .menus { display: flex; align-items: flex-end; margin: 2px 0 0 44px; }
  .menu { display: flex; flex-direction: column; padding: 4px; min-width: 110px; background: var(--bg-input); border: 1px solid var(--border-strong); border-radius: 6px; }
  .menu.sub { margin: 0 0 -46px -2px; min-width: 130px; }
  .picture:has(.menu.sub) { padding-bottom: 56px; }
  .menu span { display: flex; justify-content: space-between; padding: 2px 8px; }
  .crumbs { display: flex; gap: 6px; margin-bottom: 8px; }
  .line { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .line + .line { margin-top: 8px; }
  .app { width: 18px; height: 18px; border-radius: 5px; display: grid; place-items: center; font-weight: 700; background: var(--accent); color: var(--bg-sunken); }
  .switch { margin-left: auto; width: 28px; height: 16px; border-radius: 8px; position: relative; background: var(--accent); }
  .switch::after { content: ''; position: absolute; top: 2px; right: 2px; width: 12px; height: 12px; border-radius: 50%; background: #fff; }
  code { font-family: var(--font-mono); font-size: 11.5px; color: var(--text); padding: 3px 7px; border-radius: 4px; background: var(--bg-input); overflow-wrap: anywhere; }
  .push { padding: 3px 9px; border-radius: 4px; border: 1px solid var(--border-strong); background: var(--bg-input); color: var(--text); white-space: nowrap; }
  .aside { color: var(--text-subtle); }
</style>
