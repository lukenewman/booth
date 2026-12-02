/**
 * The library hub's state: the summary from /api/library/hub, whether Discogs
 * still accepts Booth's key, which sync is running, and which source modal is open.
 */
import type { HubSummary } from '$lib/hub';
import { backup } from './backup.svelte';

export type HubSourceKey = 'apple-music' | 'rekordbox' | 'discogs' | 'bandcamp' | 'folders' | 'backup' | 'cloud' | 'analysis' | 'takeover';

class HubStore {
  summary = $state<HubSummary | null>(null);
  discogsProblem = $state<'invalid_token' | null>(null);
  /** The local sync reads Apple Music, rekordbox, folders and Bandcamp, so one state covers all their rows. */
  syncing = $state<'local' | 'discogs' | null>(null);
  modal = $state<{ key: HubSourceKey; tab: 'settings' | 'history' } | null>(null);

  async load() {
    try {
      const res = await fetch('/api/library/hub');
      if (res.ok) this.summary = await res.json();
    } catch { /* keep the last summary */ }
  }

  /** What the old setup gate asked: only a key Discogs refuses is worth a row; offline says nothing. */
  async checkDiscogs() {
    try {
      const data = await fetch('/api/setup/discogs').then((r) => r.json());
      this.discogsProblem = data.status === 'invalid_token' ? 'invalid_token' : null;
    } catch { /* offline: nothing to say */ }
  }

  async sync(which: 'local' | 'discogs') {
    if (this.syncing) return;
    this.syncing = which;
    try {
      await fetch(`/api/sources/${which}/sync`, { method: 'POST' });
    } catch { /* the run list says what happened */ }
    finally {
      this.syncing = null;
    }
    await this.load();
  }

  open(key: HubSourceKey, tab: 'settings' | 'history' = 'settings') {
    this.modal = { key, tab };
    // Opened from outside the hub (Add → Discogs), the modal still needs to know what's connected.
    if (!this.summary) void this.load();
  }

  close() {
    const wasDiscogs = this.modal?.key === 'discogs';
    this.modal = null;
    void this.load();
    void backup.load();
    if (wasDiscogs) void this.checkDiscogs();
  }
}

export const hub = new HubStore();
