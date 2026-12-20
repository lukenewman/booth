/**
 * The first run's state (BOO-251): which step someone is on, worked out by the
 * server, and which connect step they have open over it.
 */
import { broughtIn, stillArriving, type FirstRunView, type NoteKey, type SourceChoice } from '$lib/firstRun';
import { hub } from './hub.svelte';
import { musicLibrary } from './musicLibrary.svelte';
import { rekordboxImport } from './rekordboxImport.svelte';
import { toast } from './toast.svelte';

class FirstRunStore {
  /** null until the first load lands. */
  view = $state<FirstRunView | null>(null);
  /** The connect step that's open; null shows the step `view` says. */
  screen = $state<SourceChoice | 'restore' | null>(null);
  /** They've been past what a source is. Not saved: someone who quits at the question sees it again. */
  introSeen = $state(false);
  /** iTunes is being read behind another screen, which the server can't list yet: show it coming in, not the question again. */
  behind = $state(false);
  /** This session went through the first run, so Browse may still be filling. Anyone else has nothing to follow. */
  #here = false;
  /** Notes closed this session. An answer to a request sent before the close still lists them, and mustn't bring them back. */
  #dismissed = new Set<NoteKey>();
  /** Requests in the order they were sent; an answer older than the one shown is dropped. */
  #sent = 0;
  #shown = 0;

  /** A source is being read, or is about to be: iTunes still being looked for, a rekordbox import waiting its turn. */
  get arriving(): boolean {
    return stillArriving(this.view) || musicLibrary.busy || rekordboxImport.starting;
  }

  async load() {
    await this.#ask();
  }

  /** Continue was pressed. False when the server says it isn't time yet. */
  async finish(): Promise<boolean> {
    return this.#ask({ action: 'finish' });
  }

  /** Back from a connect step. A folder can be removed in there, so ask again. */
  back() {
    // Coming back from iTunes itself after it failed, the question is right again.
    this.behind = musicLibrary.phase.kind === 'checking' || (this.behind && this.screen !== 'itunes');
    this.screen = null;
    void this.load();
  }

  /** Keep asking while music is arriving: every 2 s in the first run, 5 s once Browse is open. Returns stop. */
  follow(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const next = () => {
      if (stopped || !this.#here || !this.arriving) return;
      const reading = musicLibrary.phase.kind === 'checking';
      timer = setTimeout(async () => {
        await this.load();
        // Its own screen says so in the first run; from Browse nothing else would.
        if (!stopped && reading && this.view?.step === 'done' && musicLibrary.phase.kind === 'problem') {
          toast.show('Booth couldn’t read your iTunes library. Open iTunes in Settings to see why.', { kind: 'error' });
        }
        next();
      }, this.view?.step === 'done' ? 5000 : 2000);
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  async dismiss(key: NoteKey) {
    // Gone at once: a note that lingers until the server answers reads as a dead button.
    this.#dismissed.add(key);
    if (this.view) this.view.notes = this.view.notes.filter((k) => k !== key);
    await this.#ask({ dismiss: key });
  }

  /** A source was just connected: close its step, once the view knows about it so the question doesn't flash. */
  async connected(kind: SourceChoice) {
    await this.load();
    if (this.screen === kind) this.screen = null;
  }

  /** Read a source again after its sync failed. */
  async retry(kind: SourceChoice) {
    if (kind === 'rekordbox') {
      // Refused, as when the export changed since: its step says why and shows the new numbers.
      if (!(await rekordboxImport.retry())) this.screen = 'rekordbox';
      await this.load();
      return;
    }
    const sync = fetch(`/api/sources/${kind === 'discogs' ? 'discogs' : 'local'}/sync`, { method: 'POST' }).catch(() => null);
    await this.load(); // it reads as working straight away
    await sync;
    await this.load();
  }

  async #ask(body?: { action: 'finish' } | { dismiss: NoteKey }): Promise<boolean> {
    const n = ++this.#sent;
    try {
      const res = await fetch('/api/first-run', body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) return false;
      const view: FirstRunView = await res.json();
      if (n < this.#shown) return true; // a later answer is already showing
      this.#shown = n;
      const was = this.view;
      view.notes = view.notes.filter((k) => !this.#dismissed.has(k));
      this.view = view;
      if (view.step !== 'done') this.#here = true;
      // Compared here, not in follow(): any answer can be the one that says a source landed.
      if (this.#here && broughtIn(was, view)) hub.sourcesChanged();
      // iTunes came in after its first try failed: playlists picked back then can follow.
      const { phase } = musicLibrary;
      if (phase.kind === 'done' && phase.failed && view.sources.some((s) => s.kind === 'itunes' && (s.state === 'done' || s.state === 'empty'))) musicLibrary.synced();
      return true;
    } catch {
      return false; // keep the last view
    }
  }
}

export const firstRun = new FirstRunStore();
