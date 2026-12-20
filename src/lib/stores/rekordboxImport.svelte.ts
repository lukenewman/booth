/**
 * The import from rekordbox (BOO-341): starts it and follows it, for Settings
 * and the first run. The server does the work, so closing the dialog, the
 * window or the page doesn't stop it.
 */
import { importRunning, type ImportState } from '$lib/rekordboxImport';
import type { ImportRequest } from '$lib/server/library/rekordboxJob';
import { hub } from './hub.svelte';
import { playlists } from './playlists.svelte';

const FOLLOW_MS = 2000;

class RekordboxImportStore {
  state = $state<ImportState>({ phase: 'idle' });
  /** Asked to start; the server is still reading the export. */
  starting = $state(false);
  /** Why the last start or retry was refused, for importProblem(). */
  problem = $state<string | null>(null);
  /** The import dialog in Settings is open. */
  open = $state(false);
  /** Goes up each time an import ends, well or not. */
  ended = $state(0);
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Requests in the order they were sent: an answer to an older one is dropped. */
  #sent = 0;

  get busy(): boolean {
    return this.starting || importRunning(this.state);
  }

  /** How the last or running import stands; follows one that's running. */
  async load(): Promise<void> {
    if (this.starting) return;
    const mine = ++this.#sent;
    try {
      const res = await fetch('/api/rekordbox/import?state=1');
      if (res.ok) {
        const state: ImportState = await res.json();
        if (mine === this.#sent) this.#take(state);
        return;
      }
    } catch { /* asked again below */ }
    if (mine === this.#sent) this.#follow();
  }

  /** False when it was refused and nothing was changed; `problem` says why. */
  start(req: ImportRequest): Promise<boolean> {
    const { choices, ...rest } = req;
    return this.#post({ ...rest, ...choices });
  }

  /** The unfinished import again, with the choices it had. Can be refused like a start, when it has to begin from the export again. */
  retry(): Promise<boolean> {
    return this.#post({ retry: true });
  }

  async #post(body: object): Promise<boolean> {
    if (this.busy) return true;
    clearTimeout(this.#timer);
    const mine = ++this.#sent;
    this.starting = true;
    this.problem = null;
    let state: ImportState | null = null;
    try {
      const res = await fetch('/api/rekordbox/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await res.json().catch(() => null);
      if (res.ok) state = answer;
      else this.problem = answer?.problem ?? 'import_failed';
    } catch {
      this.problem = 'unreachable';
    }
    this.starting = false;
    if (!state) return false;
    if (mine === this.#sent) this.#take(state, true);
    void hub.load(); // its row says it's importing
    return true;
  }

  #take(state: ImportState, started = false) {
    const was = started || importRunning(this.state);
    this.state = state;
    if (importRunning(state)) this.#follow();
    else if (was) this.#finished();
  }

  #follow() {
    clearTimeout(this.#timer);
    if (importRunning(this.state)) this.#timer = setTimeout(() => void this.load(), FOLLOW_MS);
  }

  /** Even one that failed can have brought tracks in. */
  #finished() {
    this.ended++;
    void hub.load();
    hub.sourcesChanged();
    void playlists.loadList();
  }
}

export const rekordboxImport = new RekordboxImportStore();
