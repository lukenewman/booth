/**
 * Logging in to Discogs (BOO-339). Approving happens in another window, so the
 * wait lives here, not in the panel: closing Settings or pressing Back doesn't
 * lose the login, and whoever finishes it finds Booth connected.
 */
import type { LoginStatus } from '$lib/server/sources/discogs/login';
import { firstRun } from './firstRun.svelte';
import { hub } from './hub.svelte';

const LOGIN = '/api/setup/discogs/login';
const POLL_MS = 1000;

class DiscogsLoginStore {
  status = $state<LoginStatus>({ state: 'idle' });
  /** Log in was pressed, and Discogs hasn't handed over an approval page yet. */
  starting = $state(false);
  /** Bumped by every press; an answer to an older one is dropped. */
  #run = 0;

  async start() {
    if (this.starting || this.status.state === 'waiting') return;
    const run = ++this.#run;
    this.starting = true;
    const status = await this.#ask('POST');
    this.starting = false;
    if (run === this.#run) this.#show(status ?? { state: 'unreachable' }, run);
  }

  async cancel() {
    this.#run++;
    this.status = { state: 'idle' };
    await fetch(LOGIN, { method: 'DELETE' }).catch(() => null);
    // The approval may have landed a moment before the press.
    void hub.checkDiscogs();
    void hub.load();
    void firstRun.load();
  }

  /** The panel opened: pick up a login that's waiting, or that finished unseen (the page may have been reloaded), else start clean. */
  async resume() {
    if (this.starting || this.status.state === 'waiting') return;
    const run = ++this.#run;
    this.status = { state: 'idle' };
    const status = await this.#ask('GET');
    if (run !== this.#run || !status) return;
    if (status.state === 'connected') {
      // The server remembers the last login even if Discogs has refused it since, so ask.
      await hub.checkDiscogs();
      if (run !== this.#run || hub.discogsProblem || !hub.discogsUsername) return;
    } else if (status.state !== 'waiting') return;
    this.#show(status, run);
  }

  #show(status: LoginStatus, run: number) {
    this.status = status;
    if (status.state === 'waiting') setTimeout(() => void this.#poll(run), POLL_MS);
    else if (status.state === 'connected') void this.#connected(status.username);
  }

  async #poll(run: number) {
    if (run !== this.#run) return;
    const status = await this.#ask('GET');
    // One missed answer is nothing: keep waiting.
    if (run === this.#run) this.#show(status ?? this.status, run);
  }

  /** Booth is connected, and this page has just found out. */
  async #connected(username: string) {
    hub.discogsProblem = null;
    hub.discogsUsername = username;
    // Pull the collection in while the person reads the confirmation.
    void fetch('/api/sources/discogs/sync', { method: 'POST' }).catch(() => null);
    await Promise.all([hub.load(), firstRun.load()]);
    hub.sourcesChanged();
  }

  async #ask(method: 'GET' | 'POST'): Promise<LoginStatus | null> {
    try {
      const res = await fetch(LOGIN, { method });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }
}

export const discogsLogin = new DiscogsLoginStore();
