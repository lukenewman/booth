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
  /** Read, and only some playlists' tracks are to come in: waiting for them to be picked (BOO-324). No count after a restart. */
  | { kind: 'scoping'; trackCount: number | null; modifiedAt: string; live: boolean }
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
  /** How far reading the Music app's library has got, in tracks; null until the first is read. */
  reading = $state<{ done: number; total: number } | null>(null);
  /** Kept only while Booth is open; after that, playlists come in from Settings. */
  pick = $state<PlaylistPick>({ kind: 'none' });
  /** What a first connect brings in (BOO-324): the whole library, or only the tracks in playlists picked next. */
  bringing = $state<'library' | 'playlists'>('library');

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
    void this.#watchRead();
    // Saved before the library is, so no sync in between brings in the whole of it (BOO-324).
    const scoped = !opts.live && this.bringing === 'playlists';
    if (!opts.live && !(await this.saveScope(scoped ? { kind: 'playlists', ids: [] } : { kind: 'library' }))) {
      this.phase = { kind: 'problem', problem: 'unreachable' };
      return;
    }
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
    this.#onDone = onDone;
    // Switching an already connected library to live reading (`live`) isn't a first connect.
    if (!opts.live) this.pick = { kind: 'choosing' };
    if (scoped) {
      this.phase = { kind: 'scoping', trackCount: data.trackCount, modifiedAt: data.modifiedAt, live: !!data.live };
      return;
    }
    await this.#firstSync(data.trackCount, data.modifiedAt, !!data.live);
  }

  #onDone: ((r: { failed: boolean }) => void) | undefined;

  /** Asks how far the read has got, once a second, until it's over. */
  async #watchRead() {
    while (this.phase.kind === 'checking') {
      const data = await fetch('/api/setup/music').then((r) => r.json()).catch(() => null);
      if (this.phase.kind !== 'checking') break;
      this.reading = data?.reading ?? this.reading;
      await new Promise((r) => setTimeout(r, 1000));
    }
    this.reading = null;
  }

  /** Booth was closed while the library was being read: start that connect again by itself. True if there was one. */
  async resume(): Promise<boolean> {
    const data = await fetch('/api/setup/music').then((r) => r.json()).catch(() => null);
    if (!data?.interrupted || this.phase.kind !== 'idle') return false;
    this.bringing = data.scope === 'playlists' ? 'playlists' : 'library';
    void this.connect(undefined);
    return true;
  }

  async #firstSync(trackCount: number, modifiedAt: string, live: boolean) {
    this.phase = { kind: 'importing', trackCount };
    let failed = false;
    try {
      const res = await fetch('/api/sources/local/sync?fresh', { method: 'POST' });
      failed = !res.ok;
    } catch {
      failed = true;
    }
    this.phase = { kind: 'done', trackCount, modifiedAt, failed, live };
    void this.bringPlaylists();
    const onDone = this.#onDone;
    this.#onDone = undefined;
    onDone?.({ failed });
  }

  /** Saves what comes in from iTunes. The answer, or null when Booth didn't take it. */
  async saveScope(scope: { kind: 'library' } | { kind: 'playlists'; ids: string[] }): Promise<{ trackCount?: number } | null> {
    try {
      const res = await fetch('/api/setup/music/scope', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(scope) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  /**
   * Only these playlists' tracks come in, and the playlists themselves; then the first import runs.
   * None picked brings the whole library instead.
   */
  async pickScope(ids: string[], folders: string[] = [], onDone = this.#onDone) {
    const phase = this.phase;
    if (phase.kind !== 'scoping') return;
    const saved = await this.saveScope(ids.length ? { kind: 'playlists', ids: [...folders, ...ids] } : { kind: 'library' });
    if (!saved) {
      this.phase = { kind: 'problem', problem: 'unreachable' };
      return;
    }
    this.#onDone = onDone;
    this.bringing = ids.length ? 'playlists' : 'library';
    this.pick = ids.length ? { kind: 'waiting', ids } : { kind: 'choosing' };
    await this.#firstSync(saved.trackCount ?? phase.trackCount ?? 0, phase.modifiedAt, phase.live);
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
      // Booth was closed before any playlists were picked: ask again, since nothing comes in until then.
      if (data.unpicked && this.phase.kind === 'idle') {
        this.pick = { kind: 'choosing' };
        this.phase = { kind: 'scoping', trackCount: null, modifiedAt: new Date().toISOString(), live: this.live };
      }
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
