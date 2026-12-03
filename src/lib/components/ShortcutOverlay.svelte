<script lang="ts">
  let {
    open,
    onClose,
  }: {
    open: boolean;
    onClose: () => void;
  } = $props();

  const shortcuts: { key: string; label: string }[] = [
    { key: '[  ]', label: 'Previous / next rail item' },
    { key: '/', label: 'Focus search' },
    { key: 's', label: 'Star selected track  •  scan barcode in Add → Discogs' },
    { key: 'v', label: 'Mark release vetted (advances in Unvetted)' },
    { key: 'g', label: 'Edit genres & styles (advances in Untagged)' },
    { key: 'tab', label: 'Toggle tracks / releases' },
    { key: '↑ ↓', label: 'Move selection in results' },
    { key: '↵', label: 'Open confirm / confirm add' },
    { key: 'esc', label: 'Close modal / exit scanner' },
    { key: '⌘Z', label: 'Undo last add' },
    { key: 'a', label: 'Add focused track to a playlist' },
    { key: 'c', label: "Add focused release to a gig's crate" },
    { key: 'del', label: 'Remove focused track (in a playlist)' },
    { key: 'd', label: 'Open / close the track deck' },
    { key: '+  −', label: 'Zoom the deck in / out' },
    { key: ',  .', label: 'Nudge the grid 1 ms (⇧ for 10 ms)' },
    { key: '1–8', label: 'Hot cue A–H: jump, or set at the playhead (⇧ for exactly here)' },
    { key: 'M', label: 'Memory cue at the playhead (⇧ for exactly here)' },
    { key: '⇧G', label: "Compare Booth's and rekordbox's grids (deck open)" },
    { key: '⌘Z', label: 'Undo the last grid change (deck open)' },
    { key: '?', label: 'Toggle this overlay' },
  ];
</script>

{#if open}
  <div class="backdrop" onclick={onClose} role="presentation">
    <div
      class="panel"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      tabindex={-1}
    >
      <div class="title">Keyboard shortcuts</div>
      <table>
        <tbody>
          {#each shortcuts as s}
            <tr>
              <td><span class="kbd">{s.key}</span></td>
              <td>{s.label}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.6);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    z-index: 150;
  }
  .panel {
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    padding: 18px 22px;
    min-width: 280px;
  }
  .title {
    font-size: 13px;
    color: var(--text);
    margin-bottom: 12px;
    font-weight: 600;
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  td {
    padding: 5px 8px;
    font-size: 12px;
    color: var(--text-muted);
  }
  td:first-child {
    text-align: right;
    width: 1%;
    white-space: nowrap;
  }
</style>
