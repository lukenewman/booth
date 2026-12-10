<script lang="ts">
  import Listview from './Listview.svelte';
  import ReleaseRow, { type ReleaseItem } from './ReleaseRow.svelte';
  import type { Snippet } from 'svelte';
  import EmptyState from './EmptyState.svelte';


  let {
    items,
    total,
    hasMore,
    selectedId = null,
    onSelect,
    loadMore,
    emptyTitle = 'No releases',
    emptyDetail = '',
    draggableToGig = false,
    footer,
  }: {
    items: ReleaseItem[];
    total: number;
    hasMore: boolean;
    selectedId?: string | null;
    onSelect?: (id: string) => void;
    loadMore?: () => void;
    emptyTitle?: string;
    emptyDetail?: string;
    /** Library rows can be dropped on a gig in the rail; Add-view search hits can't. */
    draggableToGig?: boolean;
    /** Rendered inside the scroll, after the rows (Browse's Discogs block). */
    footer?: Snippet;
  } = $props();
</script>

<Listview
  {items}
  {total}
  {hasMore}
  {selectedId}
  {onSelect}
  {loadMore}
  {footer}
  dragMime={draggableToGig ? 'application/x-booth-release' : undefined}
>
  {#snippet headers()}
    <div class="cols">
      <span></span>
      <span>Release</span>
      <span class="right">Year</span>
      <span class="src-label">
        <span>D</span><span>i</span><span>R</span><span>P</span>
      </span>
    </div>
  {/snippet}
  {#snippet row(item)}
    <ReleaseRow {item} />
  {/snippet}
  {#snippet empty()}
    <EmptyState title={emptyTitle} detail={emptyDetail} />
  {/snippet}
</Listview>

<style>
  .cols {
    display: grid;
    grid-template-columns: 56px 1fr 56px auto auto 56px;
    gap: 14px;
    padding: 6px 14px;
    align-items: center;
    color: var(--text-subtle);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .right { text-align: right; }
  .src-label {
    display: grid;
    grid-template-columns: repeat(4, 8px);
    gap: 4px;
  }
  .src-label span {
    text-align: center;
    font-family: var(--font-mono);
    font-size: 9px;
    text-transform: none;
    letter-spacing: 0;
  }
</style>
