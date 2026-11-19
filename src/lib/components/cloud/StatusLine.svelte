<script lang="ts">
  import { onMount } from 'svelte';
  import { cloudSession } from '$lib/cloud/session.svelte';

  // Re-render the relative time every 30 s; ask for the status every 60 s
  // (events refresh it in between).
  let now = $state(Date.now());
  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 30_000);
    const poll = setInterval(() => void cloudSession.refresh(), 60_000);
    return () => { clearInterval(tick); clearInterval(poll); };
  });

  function ago(iso: string, at: number): string {
    const s = Math.max(0, Math.round((at - Date.parse(iso)) / 1000));
    if (s < 60) return 'just now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
    const d = Math.floor(h / 24);
    return `${d} ${d === 1 ? 'day' : 'days'} ago`;
  }

  const status = $derived(cloudSession.status);
  const waiting = $derived(status?.waitingForMac ?? 0);
</script>

{#if status?.snapshotAt}
  <div class="status-line" role="status">
    Updated from your Mac {ago(status.snapshotAt, now)}{#if waiting > 0}<span class="waiting"> · {waiting} {waiting === 1 ? 'edit' : 'edits'} waiting for your Mac</span>{/if}
  </div>
{/if}

<style>
  .status-line {
    flex: none;
    padding: 5px 12px;
    font-size: 11.5px;
    color: var(--text-subtle);
    border-bottom: 1px solid var(--border);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .waiting { color: var(--warn); }
</style>
