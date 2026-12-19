/** Sharing anonymous usage numbers (BOO-243): the answer, and the report "See what's sent" shows. */
import type { UsageView } from '$lib/server/usage/sharing';

class UsageStore {
  /** null until the first load lands. */
  view = $state<UsageView | null>(null);
  /** Answered in this window. */
  answered = $state(false);
  /** The last answer didn't save. */
  failed = $state(false);
  /** Requests in the order they were sent; an answer older than the one shown is dropped. */
  #sent = 0;
  #shown = 0;

  /** False when Booth didn't answer. */
  async load(): Promise<boolean> {
    return this.#ask();
  }

  /** False: not saved. */
  async answer(yes: boolean): Promise<boolean> {
    this.failed = false;
    const saved = await this.#ask({ share: yes });
    if (saved) this.answered = true;
    else this.failed = true;
    return saved;
  }

  async #ask(body?: { share: boolean }): Promise<boolean> {
    const n = ++this.#sent;
    try {
      const res = await fetch('/api/usage', body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) return false;
      const view: UsageView = await res.json();
      if (n < this.#shown) return true; // a later answer is already showing
      this.#shown = n;
      this.view = view;
      return true;
    } catch {
      return false; // keep the last view
    }
  }
}

export const usage = new UsageStore();
