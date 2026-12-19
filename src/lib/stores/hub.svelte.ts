/**
 * The library hub's state: the summary from /api/library/hub, whether Discogs
 * still accepts Booth's login, which sync is running, and which source modal is open.
 */
import type { HubSummary } from '$lib/hub';
import { backup } from './backup.svelte';
import { musicLibrary } from './musicLibrary.svelte';
import { toast } from './toast.svelte';

export type HubSourceKey = 'apple-music' | 'rekordbox' | 'discogs' | 'bandcamp' | 'folders' | 'drop' | 'takeover';

const WHY_KEY = 'booth.hub.whyClosed';
function readWhyClosed(): Record<string, boolean> {
  try {
    const saved: Record<string, boolean> = JSON.parse(localStorage.getItem(WHY_KEY) ?? '{}') ?? {};
    // The Your files card became Storage (BOO-241): a callout closed there stays closed.
    if ('files' in saved) {
      const { files, ...rest } = saved;
      return 'storage' in rest ? rest : { ...rest, storage: files };
    }
    return saved;
  } catch { return {}; }
}

class HubStore {
  summary = $state<HubSummary | null>(null);
  discogsProblem = $state<'invalid_token' | null>(null);
  /** Who Booth is logged in to Discogs as, once Discogs has said. */
  discogsUsername = $state<string | null>(null);
  /** The local sync reads Apple Music, rekordbox, folders and Bandcamp, so one state covers all their rows. */
  syncing = $state<'local' | 'discogs' | null>(null);
  modal = $state<{ key: HubSourceKey; tab: 'settings' | 'history' } | null>(null);
  /**
   * Whether the Apple Music modal shows its connect step, decided once per opening:
   * connecting flips the summary mid-import, and the step must stay to show how the import went.
   */
  appleMusicConnect = $state(false);
  /** Cards whose "why" callout was closed (BOO-233), per browser; reopened from the card's ⓘ. */
  whyClosed = $state<Record<string, boolean>>(readWhyClosed());
  /** The dev gallery shows every callout whatever this browser closed. */
  showAllWhy = false;
  /** Bumped when a modal closes, so cards that read their own endpoints refresh. */
  closedCount = $state(0);
  /** Set by the shell: what the rest of the app reloads after a sync or a newly connected source (counts, list, genres, collection). */
  afterSync: (() => void) | null = null;

  setWhyClosed(tone: string, closed: boolean) {
    this.whyClosed = { ...this.whyClosed, [tone]: closed };
    try { localStorage.setItem(WHY_KEY, JSON.stringify(this.whyClosed)); } catch { /* per-browser nicety only */ }
  }

  async load() {
    try {
      const res = await fetch('/api/library/hub');
      if (res.ok) this.summary = await res.json();
    } catch { /* keep the last summary */ }
  }

  /** What the old setup gate asked: only a login Discogs refuses is worth a row; offline says nothing. */
  async checkDiscogs() {
    try {
      const data = await fetch('/api/setup/discogs').then((r) => r.json());
      this.discogsProblem = data.status === 'invalid_token' ? 'invalid_token' : null;
      if (data.status !== 'unreachable') this.discogsUsername = data.username ?? null;
    } catch { /* offline: nothing to say */ }
  }

  /** Forget the Discogs login. Records already in Booth stay. */
  async disconnectDiscogs() {
    const ok = await fetch('/api/setup/discogs', { method: 'DELETE' }).then((r) => r.ok, () => false);
    if (!ok) {
      toast.show('Couldn’t disconnect Discogs. Try again.', { kind: 'error' });
      return;
    }
    this.discogsProblem = null;
    this.discogsUsername = null;
    await this.load();
    this.sourcesChanged();
  }

  async sync(which: 'local' | 'discogs') {
    if (this.syncing) return;
    this.syncing = which;
    let ok = false;
    try {
      ok = (await fetch(`/api/sources/${which}/sync`, { method: 'POST' })).ok;
    } catch { /* reported below */ }
    finally {
      this.syncing = null;
    }
    if (!ok) toast.show('The sync didn’t finish. Its History tab says why.', { kind: 'error' });
    else if (which === 'local') musicLibrary.synced();
    if (which === 'discogs') void this.checkDiscogs();
    await this.load();
    this.sourcesChanged();
  }

  /** Add to Library: look at the drop folder now (a settled file starts a sync), then show where it stands. */
  droppingCheck = $state(false);
  async checkDrop() {
    if (this.droppingCheck) return;
    this.droppingCheck = true;
    try {
      const res = await fetch('/api/drop-folder/check', { method: 'POST' });
      if (!res.ok) toast.show('Couldn’t check the drop folder just now.', { kind: 'error' });
    } catch {
      toast.show('Couldn’t reach Booth.', { kind: 'error' });
    }
    finally {
      this.droppingCheck = false;
    }
    await this.load();
  }

  /** Show a folder in Finder (home folder only, enforced by the server). Returns a plain-language problem, or null. */
  async reveal(path: string): Promise<string | null> {
    try {
      const res = await fetch('/api/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
      if (res.ok) return null;
      const message = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Couldn’t open that folder.';
      toast.show(message, { kind: 'error' });
      return message;
    } catch {
      toast.show('Couldn’t reach Booth.', { kind: 'error' });
      return 'Couldn’t reach Booth.';
    }
  }

  /** A sync finished or a source was connected: the rest of the app reloads what it shows. */
  sourcesChanged() {
    this.afterSync?.();
  }

  open(key: HubSourceKey, tab: 'settings' | 'history' = 'settings') {
    this.modal = { key, tab };
    if (key === 'apple-music') {
      const loaded = musicLibrary.load(); // tells the connect step whether a native file picker is there
      this.appleMusicConnect = false;
      void Promise.all([loaded, this.summary ? null : this.load()]).then(() => {
        // A connect still importing keeps its progress showing, though tracks are already arriving (BOO-246);
        // one waiting for its playlists to be picked asks for them (BOO-324).
        if (this.modal?.key === 'apple-music') this.appleMusicConnect = musicLibrary.busy || musicLibrary.phase.kind === 'scoping' || (!!this.summary && !this.summary.sources.appleMusic);
      });
    } else if (!this.summary) {
      // Opened from outside the hub (Add → Discogs), the modal still needs to know what's connected.
      void this.load();
    }
  }

  close() {
    const wasDiscogs = this.modal?.key === 'discogs';
    this.modal = null;
    this.closedCount++;
    void this.load();
    void backup.load();
    if (wasDiscogs) void this.checkDiscogs();
  }
}

export const hub = new HubStore();
