/**
 * Where analysis stands, for the title bar's icon and its popover: the status,
 * why files failed, and how long is left, measured on the page.
 */
import { analysisEtaMinutes } from '$lib/hub';
import { analysisGoing, type AnalysisStatus } from '$lib/statusIcons';
import type { FailureReason } from '$lib/analysisFailures';

class AnalysisStore {
  status = $state<AnalysisStatus | null>(null);
  /** Why files failed, biggest reasons first, fetched only when some did (BOO-265). */
  reasons = $state<{ reason: FailureReason; count: number }[]>([]);
  busy = $state(false);
  // The ETA is measured here: the first progress seen while running, and the latest.
  #first = $state<{ at: number; done: number } | null>(null);
  #lastLoad = 0;

  // Progress is the current run's (what was asked for, or the whole library), not the library's.
  going = $derived(analysisGoing(this.status));
  eta: number | null = $derived(this.going && this.status ? analysisEtaMinutes(this.#first, { at: Date.now(), done: this.status.done, total: this.status.total }) : null);

  async load(): Promise<void> {
    this.#lastLoad = Date.now();
    try {
      const res = await fetch('/api/analysis');
      if (!res.ok) return; // keep the last status
      this.status = await res.json();
    } catch { return; }
    if (this.status && this.status.failed > 0) {
      fetch('/api/analysis/failures?summary=1').then((r) => r.json())
        .then((b: { groups: { reason: FailureReason; count: number }[] }) => (this.reasons = [...b.groups].sort((x, y) => y.count - x.count)))
        .catch(() => {});
    } else this.reasons = [];
    if (this.status && analysisGoing(this.status)) {
      if (!this.#first || this.status.done < this.#first.done) this.#first = { at: Date.now(), done: this.status.done };
    } else {
      this.#first = null; // paused or done: start measuring afresh next time
    }
  }

  async save(change: { mode?: 'normal' | 'fast'; scope?: 'requested' | 'library' }): Promise<void> {
    this.busy = true;
    try {
      this.status = await fetch('/api/analysis', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) }).then((r) => r.json());
    } finally {
      this.busy = false;
    }
  }

  /** Every 5 s while running; every 30 s otherwise, so a sync that starts analysis shows up. Returns stop. */
  start(): () => void {
    void this.load();
    const t = setInterval(() => {
      if (this.going || Date.now() - this.#lastLoad >= 30_000) void this.load();
    }, 5000);
    return () => clearInterval(t);
  }
}

export const analysis = new AnalysisStore();
