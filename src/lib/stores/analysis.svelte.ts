/**
 * Where analysis stands, for the title bar's icon and its popover: the status,
 * why files failed, and how long is left, measured on the page.
 */
import { analysisEtaMinutes } from '$lib/hub';
import { etaStart, type EtaStart } from '$lib/analysisView';
import { toast } from './toast.svelte';
import { analysisGoing, type AnalysisStatus } from '$lib/statusIcons';
import type { FailureGroup, FailureReason } from '$lib/analysisFailures';

class AnalysisStore {
  status = $state<AnalysisStatus | null>(null);
  /** Files that failed, by reason, fetched while the popover shows them (BOO-265). */
  failures = $state<FailureGroup[]>([]);
  retrying = $state<FailureReason | null>(null);
  busy = false;
  // The ETA is measured here: the first progress seen while running, and the latest.
  #first = $state<EtaStart | null>(null);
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
    this.#measure();
  }

  async save(change: { mode?: 'normal' | 'fast'; scope?: 'requested' | 'library'; batteryOverride?: boolean }): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const res = await fetch('/api/analysis', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) });
      if (!res.ok) throw new Error(String(res.status));
      this.status = await res.json();
      this.#measure();
    } catch {
      toast.show('Couldn’t change that. Try again.', { kind: 'error' });
    } finally {
      this.busy = false;
    }
  }

  #measure() {
    this.#first = this.status ? etaStart(this.#first, this.status, Date.now()) : null;
  }

  async loadFailures(): Promise<void> {
    try {
      const res = await fetch('/api/analysis/failures');
      if (res.ok) this.failures = (await res.json()).groups;
    } catch { /* keep the last list */ }
  }

  /** Try one reason's files again. */
  async retry(reason: FailureReason): Promise<void> {
    if (this.retrying) return;
    this.retrying = reason;
    try {
      const res = await fetch('/api/analysis/failures', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ retry: reason }) });
      if (!res.ok) throw new Error(String(res.status));
      this.failures = (await res.json()).groups;
      await this.load();
    } catch {
      toast.show('Couldn’t try those again just now.', { kind: 'error' });
    }
    finally {
      this.retrying = null;
    }
  }

  /** Every 5 s while running or getting ready; every 30 s otherwise, so a sync that starts analysis shows up. Returns stop. */
  start(): () => void {
    void this.load();
    const t = setInterval(() => {
      if (this.going || this.status?.model === 'downloading' || Date.now() - this.#lastLoad >= 30_000) void this.load();
    }, 5000);
    return () => clearInterval(t);
  }
}

export const analysis = new AnalysisStore();
