import type { ImportSummary } from '$lib/playlistImport';
import { playlists } from './playlists.svelte';

/**
 * Whether the Apple Music library is connected, for its connect step in
 * Your library's Apple Music modal, and how far a connect has got. The
 * connect lives here, not in the panel, so switching tabs or closing the
 * window mid-import doesn't put "Find my iTunes library" back (BOO-246).
 */
export type ConnectPhase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'problem'; problem: 'missing' | 'no_permission' | 'not_a_library' | 'unreadable' | 'another_library' | 'unreachable'; path?: string; message?: string }
  | { kind: 'importing'; trackCount: number }
  | { kind: 'done'; trackCount: number; modifiedAt: string; failed: boolean; live: boolean };

/**
 * The playlists to bring over with the library (BOO-333). Asked for as soon as the library has been
 * read, sent once its tracks are in: sooner would bring in playlists full of missing tracks.
 */
export type PlaylistPick =
  | { kind: 'none' }
  | { kind: 'choosing' }
  | { kind: 'waiting'; ids: string[] }
  | { kind: 'importing'; ids: string[] }
  | { kind: 'done'; summary: ImportSummary }
  | { kind: 'problem'; ids: string[]; message: string };

class MusicLibraryStore {
  /** null until the first load lands. */
  connected = $state<boolean | null>(null);
  nudgeDismissed = $state(false);
  /** The desktop app can show a native Open dialog; a browser can't give a path. */
  canChooseFile = $state(false);
  /** Booth reads the Music app's library itself, not an export (BOO-259). */
  live = $state(false);
  /** Whether this Mac can read the library live: the desktop app, or `bun dev` with Swift. */
  liveAvailable = $state(false);
  phase = $state<ConnectPhase>({ kind: 'idle' });
  /** Kept only while Booth is open; after that, playlists come in from Settings. */
  pick = $state<PlaylistPick>({ kind: 'none' });

  get busy() {
    return this.phase.kind === 'checking' || this.phase.kind === 'importing';
  }

  /**
   * Save the library's path (read live or found, or the one given) and run
   * the first import. `onDone` runs when the import ends, `failed` when it
   * didn't work. `live` reads the Music app's library or fails, never an export.
   */
  async connect(path: string | undefined, onDone?: (r: { failed: boolean }) => void, opts: { live?: boolean } = {}) {
    if (this.busy) return;
    this.phase = { kind: 'checking' };
    let data: any;
    try {
      const res = await fetch('/api/setup/music', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(path ? { path } : opts.live ? { live: true } : {}),
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.phase = { kind: 'problem', problem: data?.problem ?? 'unreachable', path: data?.path, message: data?.message };
        return;
      }
    } catch {
      this.phase = { kind: 'problem', problem: 'unreachable' };
      return;
    }

    this.connected = true;
    this.live = !!data.live;
    // Switching an already connected library to live reading (`live`) isn't a first connect.
    if (!opts.live) this.pick = { kind: 'choosing' };
    this.phase = { kind: 'importing', trackCount: data.trackCount };
    let failed = false;
    try {
      const res = await fetch('/api/sources/local/sync?fresh', { method: 'POST' });
      failed = !res.ok;
    } catch {
      failed = true;
    }
    this.phase = { kind: 'done', trackCount: data.trackCount, modifiedAt: data.modifiedAt, failed, live: !!data.live };
    void this.bringPlaylists();
    onDone?.({ failed });
  }

  /** The playlists picked while connecting; none means not now. */
  async pickPlaylists(ids: string[]) {
    this.pick = ids.length ? { kind: 'waiting', ids } : { kind: 'none' };
    await this.bringPlaylists();
  }

  /** A later sync worked, so whatever waited on the first one can go ahead. */
  synced() {
    if (this.phase.kind === 'done' && this.phase.failed) this.phase = { ...this.phase, failed: false };
    void this.bringPlaylists();
  }

  /** Imports the picked playlists, once the tracks are in. Does nothing until then, or with none waiting. */
  async bringPlaylists({ again = false } = {}) {
    const pick = this.pick;
    if (pick.kind !== 'waiting' && !(again && pick.kind === 'problem')) return;
    if (this.phase.kind !== 'done' || this.phase.failed) return;
    const { ids } = pick;
    this.pick = { kind: 'importing', ids };
    try {
      const res = await fetch('/api/playlists/import/music', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pick: ids }) });
      const body = await res.json().catch(() => ({}));
      this.pick = res.ok ? { kind: 'done', summary: body } : { kind: 'problem', ids, message: body.message ?? 'The import didn’t work, and nothing was added.' };
    } catch {
      this.pick = { kind: 'problem', ids, message: 'Booth didn’t answer.' };
    }
    if (this.pick.kind === 'done') await playlists.loadList();
  }

  async choose(onDone?: (r: { failed: boolean }) => void) {
    try {
      const res = await fetch('/api/setup/music/choose', { method: 'POST' });
      const data = await res.json();
      if (data?.path) await this.connect(data.path, onDone);
    } catch {
      this.phase = { kind: 'problem', problem: 'unreachable' };
    }
  }

  async load() {
    try {
      const res = await fetch('/api/setup/music');
      if (!res.ok) return;
      const data = await res.json();
      this.connected = data.status === 'connected';
      this.nudgeDismissed = !!data.nudgeDismissed;
      this.canChooseFile = !!data.canChooseFile;
      this.live = !!data.live;
      this.liveAvailable = !!data.liveAvailable;
    } catch {
      // silent: the nudge just won't show
    }
  }

  async dismissNudge() {
    this.nudgeDismissed = true;
    await fetch('/api/setup/music/dismiss', { method: 'POST' }).catch(() => {});
  }
}

export const musicLibrary = new MusicLibraryStore();
