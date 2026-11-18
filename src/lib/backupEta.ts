/**
 * Backup progress as people read it: how far through, and roughly how long
 * is left (BOO-113). Time left comes from the copy speed over the last
 * minute of samples, not since the start: a backup spends its first stretch
 * working out what to copy, and its speed changes between small and large
 * files, so the average since the start would mislead.
 */
export interface ProgressSample { at: number; bytes: number }

const WINDOW_MS = 60_000;
const MIN_SPAN_MS = 10_000;

export function backupProgress(samples: ProgressSample[], bytesTotal: number): { percent: number; remainingMs: number | null } {
  const last = samples.at(-1);
  if (!last || bytesTotal <= 0) return { percent: 0, remainingMs: null };
  const percent = Math.min(100, Math.floor((last.bytes / bytesTotal) * 100));
  const recent = samples.filter((s) => s.at >= last.at - WINDOW_MS);
  const first = recent[0];
  const span = last.at - first.at;
  const copied = last.bytes - first.bytes;
  if (span < MIN_SPAN_MS || copied <= 0) return { percent, remainingMs: null };
  const remainingMs = (Math.max(0, bytesTotal - last.bytes) / copied) * span;
  return { percent, remainingMs };
}

export function formatRemaining(ms: number): string {
  if (ms < 60_000) return 'under a minute left';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `about ${min} min left`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `about ${h} h ${m} min left` : `about ${h} h left`;
}
