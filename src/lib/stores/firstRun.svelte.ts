/**
 * The first run's state (BOO-251): which step someone is on, worked out by the
 * server, and which connect step they have open over it.
 */
import type { FirstRunView, NoteKey, SourceChoice } from '$lib/firstRun';

class FirstRunStore {
  /** null until the first load lands. */
  view = $state<FirstRunView | null>(null);
  /** The connect step that's open; null shows the step `view` says. */
  screen = $state<SourceChoice | 'restore' | null>(null);

  async load() {
    await this.#ask();
  }

  /** Continue was pressed. False when the server says it isn't time yet. */
  async finish(): Promise<boolean> {
    return this.#ask({ action: 'finish' });
  }

  async dismiss(key: NoteKey) {
    // Gone at once: a note that lingers until the server answers reads as a dead button.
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
    const sync = fetch(`/api/sources/${kind === 'discogs' ? 'discogs' : 'local'}/sync`, { method: 'POST' }).catch(() => null);
    await this.load(); // it reads as working straight away
    await sync;
    await this.load();
  }

  async #ask(body?: { action: 'finish' } | { dismiss: NoteKey }): Promise<boolean> {
    try {
      const res = await fetch('/api/first-run', body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) return false;
      this.view = await res.json();
      return true;
    } catch {
      return false; // keep the last view
    }
  }
}

export const firstRun = new FirstRunStore();
