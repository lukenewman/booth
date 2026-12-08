/**
 * How one backup reads as a hub row (the Backups and Booth Cloud cards): its
 * mark, its one line, and what its last run did for the row's details.
 */
import type { RowMark, RowPlace } from '$lib/components/hub/HubRow.svelte';
import type { DestinationStatus } from '$lib/stores/backup.svelte';
import { formatBytes } from '$lib/stores/backup.svelte';
import { backedUpLabel } from '$lib/hub';
import { formatRemaining } from '$lib/backupEta';

const n = (x: number) => x.toLocaleString();
const s = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

export function backupMark(d: DestinationStatus): RowMark {
  if (d.running) return 'current';
  return d.lastBackupAt && !d.releasesNotBackedUp ? 'done' : 'needs';
}

export function backupLine(d: DestinationStatus, p: { percent: number; remainingMs: number | null }): string {
  const cloud = d.destination.kind === 'cloud';
  if (d.running) {
    if (!d.running.filesTotal) return 'Looking at what needs copying…';
    return `Backing up · ${p.percent}% of ${formatBytes(d.running.bytesTotal)}${p.remainingMs !== null ? ` · ${formatRemaining(p.remainingMs)}` : ''}`;
  }
  const since = backedUpLabel(d.daysSince);
  if (cloud && d.destination.needsCode) return 'Paused: enter a recovery code to keep backing up';
  if (!d.destination.online) return `${since} · ${cloud ? 'can’t be reached' : 'drive not connected'}`;
  if (d.lastRun?.state === 'stopped') return `${since} · stopped part-way, carries on next time`;
  if (d.lastRun?.state === 'failed') return `${since} · ${cloud ? 'interrupted, carries on by itself' : 'last backup failed'}`;
  return d.releasesNotBackedUp ? `${since} · ${s(d.releasesNotBackedUp, 'release')} to ${cloud ? 'upload' : 'copy'}` : since;
}

/** A drive when the backup sits at the top of a volume, else a folder. */
export function backupPlace(d: DestinationStatus): RowPlace {
  if (d.destination.kind === 'cloud') return 'cloud';
  return /^\/Volumes\/[^/]+\/?$/.test(d.destination.path) ? 'drive' : 'folder';
}

/**
 * The Backups card's line for a folder: like backupLine, but the release count
 * lives on the row's button, so an idle row says how much is waiting instead.
 */
export function folderLine(d: DestinationStatus, p: { percent: number; remainingMs: number | null }): string {
  const line = backupLine(d, p);
  if (d.running || !d.destination.online || d.lastRun?.state === 'stopped' || d.lastRun?.state === 'failed' || !d.releasesNotBackedUp) return line;
  return `${backedUpLabel(d.daysSince)} · ${formatBytes(d.bytesToCopy)} to copy`;
}

/** What still needs saying under a folder row once its line and button say the rest: failures and same-disk. */
export function folderNotes(d: DestinationStatus): string[] {
  const out: string[] = [];
  const r = d.lastRun;
  if (r?.state === 'done' && r.failed && !r.verify) out.push(`${s(r.failed, 'file')} couldn’t be copied; they’ll be tried again.`);
  if (r?.state === 'failed' && r.error) out.push(r.error);
  if (d.destination.sameDisk) out.push('On the same disk as your music, so it won’t help if that disk fails.');
  return out;
}

function ago(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  const mins = Math.floor(ms / 60_000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} minutes ago`;
  const days = Math.floor(ms / 86_400_000);
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

/** What the last finished run did, and anything that went wrong, for the row's details. */
export function backupDetails(d: DestinationStatus): string[] {
  const out: string[] = [];
  const r = d.lastRun;
  const cloud = d.destination.kind === 'cloud';
  if (r?.state === 'done' && r.finishedAt) {
    if (cloud && r.verify) out.push(`Check finished ${ago(r.finishedAt)}: ${s(r.checked, 'file')} downloaded and matched what was backed up${r.failed ? `; ${n(r.failed)} didn’t` : ''}.`);
    else if (cloud) out.push(`Backup finished ${ago(r.finishedAt)}: ${r.copied ? `uploaded ${s(r.copied, 'file')} (${formatBytes(r.bytes)})` : 'nothing new to upload'}.`);
    else if (r.verify) out.push(`Verify finished ${ago(r.finishedAt)}: ${s(r.checked, 'copy', 'copies')} intact${r.copied ? `, ${n(r.copied)} copied fresh` : ''}.`);
    else out.push(`Backup finished ${ago(r.finishedAt)}: ${r.copied ? `copied ${s(r.copied, 'file')}` : 'nothing new to copy'}${r.moved ? `; moved ${n(r.moved)} into the new folder layout` : ''}.`);
    if (r.failed && !r.verify) out.push(`${s(r.failed, 'file')} couldn’t be ${cloud ? 'uploaded' : 'copied'}; they’ll be tried again.`);
  } else if (r?.state === 'failed' && r.error) {
    out.push(r.error);
  }
  if (d.releasesNotBackedUp && !d.running) out.push(`${s(d.releasesNotBackedUp, 'release')} not in it yet (${formatBytes(d.bytesToCopy)} to ${cloud ? 'upload' : 'copy'}).`);
  if (d.destination.sameDisk) out.push('This folder is on the same disk as your music, so it won’t help if that disk fails.');
  return out;
}
