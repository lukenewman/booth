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
    this.phase = { kind: 'importing', trackCount: data.trackCount };
    let failed = false;
    try {
      const res = await fetch('/api/sources/local/sync?fresh', { method: 'POST' });
      failed = !res.ok;
    } catch {
      failed = true;
    }
    this.phase = { kind: 'done', trackCount: data.trackCount, modifiedAt: data.modifiedAt, failed, live: !!data.live };
    onDone?.({ failed });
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
