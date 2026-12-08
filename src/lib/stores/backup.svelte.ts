/**
 * Backup status, shared by the backup panel, the Backups and Booth Cloud cards in Your library and
 * the nudge above the library. Polls while a run is going, sampling bytes for time left.
 */
import { backupProgress, type ProgressSample } from '$lib/backupEta';
import { chooseFolder } from '$lib/pickFolder';

export interface DestinationStatus {
  /** A folder, or Booth Cloud (`path` is its address; `needsCode`/`problem` say why it's not online). */
  destination: { id: string; kind: 'folder' | 'cloud'; path: string; sameDisk: boolean; online: boolean; needsCode?: boolean; problem?: string | null };
  lastBackupAt: string | null;
  daysSince: number | null;
  releasesNotBackedUp: number;
  filesToCopy: number;
  bytesToCopy: number;
  filesHeld: number;
  running: { startedAt: string; filesTotal: number; filesDone: number; bytesTotal: number; bytesDone: number } | null;
  lastRun: { state: string; finishedAt: string | null; error: string | null; failed: number; copied: number; moved: number; checked: number; verify: boolean; bytes: number } | null;
}

export interface BackupStatus {
  destinations: DestinationStatus[];
  lastBackupAt: string | null;
  daysSince: number | null;
  releasesNotBackedUp: number;
  running: boolean;
  /** Whether this Mac is connected to a Booth Cloud, and the cloud backup's state. */
  cloud?: { connected: boolean; online: boolean; needsCode: boolean; problem: string | null };
  /** Missing files Booth Cloud could bring back, and the last restore of them. */
  restore?: {
    missing: { files: number; releases: number; bytes: number };
    last: { state: string; finishedAt: string | null; filesTotal: number; filesDone: number; bytesTotal: number; bytesDone: number; restored: number; failed: number; error: string | null } | null;
  };
}

const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

class BackupStore {
  status = $state<BackupStatus | null>(null);
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bytes copied at each poll of a run, the last two minutes, keyed by destination and run. */
  private samples: Record<string, ProgressSample[]> = {};
  /** Adding a backup folder, from the Backups card or Your files: the chooser, or a typed path when it can't open. */
  adding = $state<{ busy: boolean; typing: boolean; problem: string | null }>({ busy: false, typing: false, problem: null });

  async load() {
    try {
      this.status = await fetch('/api/backup').then((r) => r.json());
    } catch { /* keep the last status */ }
    const now = Date.now();
    for (const d of this.status?.destinations ?? []) {
      if (!d.running?.filesTotal) continue;
      const key = `${d.destination.id}:${d.running.startedAt}`;
      this.samples[key] = [...(this.samples[key] ?? []).filter((x) => x.at > now - 120_000), { at: now, bytes: d.running.bytesDone }];
    }
    if (this.timer) clearTimeout(this.timer);
    // A queued "back up all" has gaps between destinations, so keep polling a moment after.
    if (this.status?.running) this.timer = setTimeout(() => void this.load(), 2000);
  }

  /** How far a running backup is, and roughly how long is left (null until there's a minute's speed to go on). */
  progress(d: DestinationStatus): { percent: number; remainingMs: number | null } {
    if (!d.running) return { percent: 0, remainingMs: null };
    const s = this.samples[`${d.destination.id}:${d.running.startedAt}`] ?? [{ at: Date.now(), bytes: d.running.bytesDone }];
    return backupProgress(s, d.running.bytesTotal);
  }

  /** Open the Mac's folder chooser and add what's picked; falls back to typing a path when the chooser can't open. */
  async chooseAndAdd() {
    this.adding = { busy: true, typing: false, problem: null };
    const r = await chooseFolder('Choose a folder for a Booth backup', '/Volumes');
    if (r.error) { this.adding = { busy: false, typing: true, problem: r.error }; return; }
    if (!r.path) { this.adding = { busy: false, typing: false, problem: null }; return; }
    await this.addTyped(r.path);
  }

  async addTyped(path: string) {
    this.adding = { ...this.adding, busy: true, problem: null };
    const problem = await this.addDestination(path);
    this.adding = { busy: false, typing: !!problem && this.adding.typing, problem };
  }

  async addDestination(path: string): Promise<string | null> {
    const res = await post('/api/backup', { path });
    if (!res.ok) return (await res.json().catch(() => ({}))).error ?? 'Something went wrong.';
    await this.load();
    return null;
  }

  async removeDestination(id: string): Promise<string | null> {
    const res = await fetch(`/api/backup/${id}`, { method: 'DELETE' });
    await this.load();
    return res.ok ? null : ((await res.json().catch(() => ({}))).error ?? 'Something went wrong.');
  }

  /** One destination, or every connected one when `destinationId` is omitted. */
  async start(opts: { destinationId?: string; verify?: boolean | 'all' } = {}) {
    await post('/api/backup/run', opts);
    await this.load();
  }

  /** Turn Booth Cloud backup on (with a recovery code when the Keychain lost the key). `codes` are new recovery codes to show once. */
  async enableCloud(code?: string): Promise<{ codes?: string[] | null; needsCode?: boolean; error?: string }> {
    const res = await post('/api/backup/cloud', code ? { code } : {});
    const data = await res.json().catch(() => ({}));
    await this.load();
    if (res.ok) return { codes: data.codes ?? null };
    if (data.error === 'needs_code') return { needsCode: true };
    if (data.error === 'wrong_code') return { error: 'That recovery code isn’t right.' };
    if (data.error === 'unreachable') return { error: 'Booth Cloud can’t be reached.' };
    if (data.error === 'not_connected') return { error: 'Connect to Booth Cloud first.' };
    return { error: typeof data.error === 'string' ? data.error : 'Something went wrong.' };
  }

  /** Get missing files back from Booth Cloud. An error message, or null when it started. */
  async restoreMissing(): Promise<string | null> {
    const res = await post('/api/restore/missing');
    await this.load();
    if (res.ok) return null;
    const data = await res.json().catch(() => ({}));
    if (data.error === 'busy') return 'A backup is running; try again when it’s done.';
    if (data.error === 'detached') return 'This Mac was restored from Booth Cloud and isn’t syncing yet.';
    return 'Something went wrong.';
  }

  async disableCloud(): Promise<string | null> {
    const res = await fetch('/api/backup/cloud', { method: 'DELETE' });
    await this.load();
    if (res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.error === 'unreachable' ? 'Booth Cloud can’t be reached, so backup is still on there. Try again when it’s back.' : (data.error ?? 'Something went wrong.');
  }

  async stop() {
    await post('/api/backup/stop');
    await this.load();
  }
}

export const backup = new BackupStore();

export const formatBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/** A destination's short name: the drive's name for an external one, else the folder's. */
export function destinationLabel(path: string): string {
  const vol = /^\/Volumes\/([^/]+)/.exec(path);
  if (vol) return vol[1];
  return path.split('/').filter(Boolean).pop() ?? path;
}
